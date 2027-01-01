package jsemit

import (
	"fmt"
	"maps"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type controlEmission struct {
	next        int
	names       map[string]bool
	arrowBodies map[*syntax.Arrow]string
}

type controlValue struct {
	code       string
	precedence int
}

type continueExpression func(controlValue) []string

func controlAtomic(value string) controlValue {
	return controlValue{code: value, precedence: 16}
}

func (e emitter) emittedControlValue(node syntax.Node) controlValue {
	precedence := controlPrecedence(node)
	if e.autoAwaited[node] {
		precedence = 14
	}
	return controlValue{e.expression(node, 0), precedence}
}

func controlPrecedence(node syntax.Node) int {
	switch node := node.(type) {
	case *syntax.Binary:
		return syntax.Precedence(node.Operator)
	case *syntax.Arrow, *syntax.Conditional:
		return 1
	case *syntax.Unary:
		return 14
	case *syntax.Assertion:
		return controlPrecedence(node.Expression)
	}
	return 16
}

func controlExpressionState(root syntax.Node, arrows map[*syntax.Arrow]string) *controlEmission {
	state := &controlEmission{names: make(map[string]bool), arrowBodies: arrows}
	syntax.Walk(root, func(node syntax.Node) {
		if identifier, ok := node.(*syntax.Identifier); ok {
			state.names[identifier.Name] = true
		}
	})
	return state
}

func (e *emitter) lowerControlExpressions(program *syntax.Program) {
	e.control = controlExpressionState(program, make(map[*syntax.Arrow]string))
	for index := len(program.Body) - 1; index >= 0; index-- {
		syntax.Walk(program.Body[index], func(node syntax.Node) {
			if arrow, ok := node.(*syntax.Arrow); ok && e.containsControlExpression(arrow.Body) {
				e.control.arrowBodies[arrow] = e.returnBlock(arrow.Body)
			}
		})
	}
}

func (e emitter) containsControlExpression(root syntax.Node) bool {
	found := false
	syntax.WalkNodes(root, func(node syntax.Node) bool {
		if found {
			return false
		}
		switch node := node.(type) {
		case *syntax.Function, *syntax.FunctionValue, *syntax.Arrow, *syntax.Class, *syntax.Block:
			return false
		case *syntax.Match:
			found = matchSubjectInline(node) || e.matchNeedsOuterScope(node)
			return false
		case *syntax.If, *syntax.BranchStatement:
			found = true
			return false
		case *syntax.Expression:
			if node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement {
				found = true
				return false
			}
		}
		return true
	}, nil)
	return found
}

func controlBlock(lines []string) string {
	if len(lines) == 0 {
		return "{}"
	}
	return "{\n" + strings.Join(lines, "\n") + "\n}"
}

func statementsAsBody(lines []string) string {
	if len(lines) == 1 {
		return lines[0]
	}
	return controlBlock(lines)
}

func returning(value controlValue) []string { return []string{"return " + value.code + ";"} }

func (e emitter) temporaryIdentifier() string {
	for {
		name := fmt.Sprintf("__vexa_control_%d", e.control.next)
		e.control.next++
		if !e.control.names[name] {
			e.control.names[name] = true
			return name
		}
	}
}

func (e emitter) lowerControlStatement(node syntax.Node) (string, bool) {
	if e.control == nil {
		return "", false
	}
	switch node := node.(type) {
	case *syntax.Variable:
		if name, simple := node.Name.(*syntax.Identifier); simple && node.Initializer != nil && e.containsControlExpression(node.Initializer) {
			binding := e.bindingName(name)
			slot := e.reserveStatement(node.Initializer)
			lines := e.lowerControlExpression(node.Initializer, func(value controlValue) []string {
				return []string{binding + " = " + value.code + ";"}
			})
			code := strings.Join(lines, "\n")
			e.recordStatement(slot, code)
			return "let " + binding + ";\n" + code, true
		}
	case *syntax.Expression:
		if match, ok := node.Expression.(*syntax.Match); ok && node.Kind == syntax.ExpressionStatement && matchSubjectInline(match) {
			return e.matchChain(match, e.inlineMatchSubject(match), e.matchStatement), true
		}
		if node.Expression != nil && e.containsControlExpression(node.Expression) {
			var continuation continueExpression
			switch node.Kind {
			case syntax.ReturnStatement:
				continuation = returning
			case syntax.ThrowStatement:
				continuation = func(value controlValue) []string { return []string{"throw " + value.code + ";"} }
			case syntax.ExpressionStatement:
				continuation = func(value controlValue) []string { return []string{value.code + ";"} }
			}
			if continuation != nil {
				return strings.Join(e.lowerControlExpression(node.Expression, continuation), "\n"), true
			}
		}
	case *syntax.If:
		if e.containsControlExpression(node.Condition) {
			lines := e.lowerControlExpression(node.Condition, func(condition controlValue) []string {
				code := "if (" + condition.code + ") " + e.statement(node.ThenBranch)
				if node.ElseBranch != nil {
					code += " else " + e.statement(node.ElseBranch)
				}
				return []string{code}
			})
			return strings.Join(lines, "\n"), true
		}
	case *syntax.While:
		if e.containsControlExpression(node.Condition) {
			body := e.statement(node.Body)
			iteration := e.lowerControlExpression(node.Condition, func(condition controlValue) []string {
				return []string{"if (!" + wrap(condition.code, condition.precedence, 14) + ") break;", body}
			})
			return "while (true) " + controlBlock(iteration), true
		}
	case *syntax.ForEach:
		if _, prepared := e.controlValues[node.Iterable]; !prepared && e.containsControlExpression(node.Iterable) {
			lines := e.lowerControlExpression(node.Iterable, func(iterable controlValue) []string {
				return []string{e.withControlValue(node.Iterable, iterable).statement(node)}
			})
			return strings.Join(lines, "\n"), true
		}
	}
	return "", false
}

func (e emitter) lowerIfExpression(node *syntax.If, next continueExpression, onMissing func() []string) []string {
	return e.lowerControlExpression(node.Condition, func(condition controlValue) []string {
		code := "if (" + condition.code + ") " + statementsAsBody(e.lowerValueBranch(node.ThenBranch, next))
		var otherwise []string
		if node.ElseBranch == nil && onMissing != nil {
			otherwise = onMissing()
		} else {
			otherwise = e.lowerValueBranch(node.ElseBranch, next)
		}
		if len(otherwise) > 0 {
			code += " else " + statementsAsBody(otherwise)
		}
		return []string{code}
	})
}

// Join before lowering the next element so each condition emits the suffix only once.
func (e emitter) lowerArrayElement(element *syntax.If, next continueExpression) []string {
	name := e.temporaryIdentifier()
	assign := func(value string) []string { return []string{name + " = " + value + ";"} }
	lines := []string{"let " + name + ";"}
	lines = append(lines, e.lowerIfExpression(element, func(value controlValue) []string {
		if element.ElseBranch == nil {
			return assign("[" + value.code + "]")
		}
		return assign(value.code)
	}, func() []string { return assign("[]") })...)
	result := name
	if element.ElseBranch == nil {
		result = "..." + name
	}
	return append(lines, next(controlAtomic(result))...)
}

// Field and parameter initializers have no enclosing statement to hold the branches.
func (e emitter) lowerControlInitializer(expression syntax.Node) string {
	e.control = controlExpressionState(expression, e.control.arrowBodies)
	return e.returnBlock(expression)
}

func (e emitter) returnBlock(expression syntax.Node) string {
	scope := e.withOptionalAssignmentScope()
	lines := scope.lowerControlExpression(expression, returning)
	if declaration := scope.optionalAssignmentDeclaration(); declaration != "" {
		lines = append([]string{declaration}, lines...)
	}
	return controlBlock(lines)
}

func (e emitter) lowerComprehensionBody(node *syntax.Comprehension, push continueExpression) string {
	if !e.containsControlExpression(node.Body) {
		return statementsAsBody(push(e.emittedControlValue(node.Body)))
	}
	e.control = controlExpressionState(node, e.control.arrowBodies)
	if test, ok := node.Body.(*syntax.If); ok {
		return statementsAsBody(e.lowerIfExpression(test, push, func() []string { return nil }))
	}
	return statementsAsBody(e.lowerControlExpression(node.Body, push))
}

func (e emitter) lowerControlExpression(expression syntax.Node, continuation continueExpression) []string {
	switch node := expression.(type) {
	case *syntax.Expression:
		if node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement {
			return []string{e.statement(node)}
		}
		return e.lowerControlExpression(node.Expression, continuation)
	case *syntax.BranchStatement:
		return []string{e.statement(node)}
	case *syntax.If:
		return e.lowerIfExpression(node, continuation, nil)
	case *syntax.Match:
		emit := func(subject string) string {
			chain := e.matchChain(node, subject, func(body syntax.Node) string {
				return statementsAsBody(e.matchValueBranch(body, continuation))
			})
			if len(node.Arms) != 0 {
				last := node.Arms[len(node.Arms)-1]
				if last.Condition != nil || last.Pattern != nil {
					chain += " else " + statementsAsBody(continuation(controlAtomic("undefined")))
				}
			}
			return chain
		}
		if matchSubjectInline(node) {
			return []string{emit(e.inlineMatchSubject(node))}
		}
		if e.matchNeedsOuterScope(node) {
			return e.lowerControlExpression(node.Subject, func(value controlValue) []string {
				name := syntax.UnusedIdentifierName(node, "__vexa_match_subject")
				return []string{controlBlock([]string{"const " + name + " = " + value.code + ";", emit(name)})}
			})
		}
	}
	if !e.containsControlExpression(expression) {
		return continuation(e.emittedControlValue(expression))
	}
	switch node := expression.(type) {
	case *syntax.Binary:
		if node.Kind == syntax.AssignmentExpression {
			return e.controlAssignment(node, continuation)
		}
		if node.Operator == "&&" || node.Operator == "||" || node.Operator == "??" {
			return e.lowerLogicalExpression(node, continuation)
		}
		return e.lowerExpressionSequence(node, []syntax.Node{node.Left, node.Right}, continuation)
	case *syntax.Call:
		return e.controlCall(node, continuation)
	case *syntax.New:
		return e.lowerExpressionSequence(node, append([]syntax.Node{node.Callee}, node.Args...), continuation)
	case *syntax.Conditional:
		return e.lowerControlExpression(node.Test, func(condition controlValue) []string {
			whenTrue := statementsAsBody(e.lowerControlExpression(node.Consequent, continuation))
			whenFalse := statementsAsBody(e.lowerControlExpression(node.Alternate, continuation))
			return []string{"if (" + condition.code + ") " + whenTrue + " else " + whenFalse}
		})
	case *syntax.Unary:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.Update:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.Range:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Start, node.End}, continuation)
	case *syntax.Assertion:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Expression}, continuation)
	case *syntax.NonNull:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Expression}, continuation)
	case *syntax.Spread:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.NamedArgument:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Value}, continuation)
	case *syntax.PropertyReference:
		return e.lowerExpressionSequence(node, []syntax.Node{node.Object}, continuation)
	case *syntax.Member:
		if node.Computed {
			return e.lowerExpressionSequence(node, []syntax.Node{node.Object, node.Property}, continuation)
		}
		return e.lowerExpressionSequence(node, []syntax.Node{node.Object}, continuation)
	case *syntax.Array:
		var elements []syntax.Node
		for _, element := range node.Elements {
			if base, bare := element.(syntax.Base); !bare || base.Kind != syntax.ArrayHole {
				elements = append(elements, element)
			}
		}
		return e.lowerExpressionSequence(node, elements, continuation)
	case *syntax.Comprehension:
		// Lower each source independently. The body runs later, inside the loop.
		return e.lowerExpressionSequence(node, []syntax.Node{node.Iterable}, continuation)
	case *syntax.Object:
		var operands []syntax.Node
		for _, property := range node.Properties {
			switch property := property.(type) {
			case *syntax.ObjectEntry:
				if property.Computed {
					operands = append(operands, property.Key)
				}
				operands = append(operands, property.Value)
			case *syntax.ObjectSpread:
				operands = append(operands, property.Argument)
			}
		}
		return e.lowerExpressionSequence(node, operands, continuation)
	case *syntax.Comma:
		return e.controlComma(node.Expressions, continuation)
	}
	return continuation(e.emittedControlValue(expression))
}

func (e emitter) lowerValueBranch(node syntax.Node, continuation continueExpression) []string {
	if node == nil {
		return continuation(controlAtomic("undefined"))
	}
	if body, block := node.(*syntax.Block); block {
		if len(body.Body) == 0 {
			return continuation(controlAtomic("undefined"))
		}
		last := len(body.Body) - 1
		var lines []string
		for _, statement := range body.Body[:last] {
			slot := e.reserveStatement(statement)
			if code := e.statement(statement); code != "" {
				e.recordStatement(slot, code)
				lines = append(lines, code)
			}
		}
		slot := e.reserveStatement(body.Body[last])
		value := e.lowerValueBranch(body.Body[last], continuation)
		if e.blockStatements != nil {
			e.recordStatement(slot, strings.Join(value, "\n"))
		}
		lines = append(lines, value...)
		return []string{controlBlock(lines)}
	}
	switch node.(type) {
	case *syntax.Expression, *syntax.BranchStatement, *syntax.If:
		return e.lowerControlExpression(node, continuation)
	default:
		return append([]string{e.statement(node)}, continuation(controlAtomic("undefined"))...)
	}
}

func (e emitter) lowerLogicalExpression(node *syntax.Binary, continuation continueExpression) []string {
	return e.lowerControlExpression(node.Left, func(left controlValue) []string {
		temporary := e.temporaryIdentifier()
		condition := temporary
		switch node.Operator {
		case "||":
			condition = "!" + temporary
		case "??":
			condition += " == null"
		}
		whenTrue := statementsAsBody(e.lowerControlExpression(node.Right, continuation))
		whenFalse := statementsAsBody(continuation(controlAtomic(temporary)))
		return []string{
			"const " + temporary + " = " + left.code + ";",
			"if (" + condition + ") " + whenTrue + " else " + whenFalse,
		}
	})
}

func (e emitter) controlCall(call *syntax.Call, continuation continueExpression) []string {
	if member, ok := call.Callee.(*syntax.Member); ok {
		operands := []syntax.Node{member.Object}
		if member.Computed {
			operands = append(operands, member.Property)
		}
		return e.lowerExpressionSequence(call, append(operands, call.Args...), continuation)
	}
	return e.lowerExpressionSequence(call, append([]syntax.Node{call.Callee}, call.Args...), continuation)
}

func (e emitter) withControlValue(node syntax.Node, value controlValue) emitter {
	e.controlValues = maps.Clone(e.controlValues)
	if e.controlValues == nil {
		e.controlValues = make(map[syntax.Node]controlValue)
	}
	e.controlValues[node] = value
	return e
}

func (e emitter) controlAssignment(node *syntax.Binary, continuation continueExpression) []string {
	if member, ok := node.Left.(*syntax.Member); ok {
		return e.lowerControlExpression(member.Object, func(object controlValue) []string {
			objectName := e.temporaryIdentifier()
			receiver := e.withControlValue(member.Object, controlAtomic(objectName))
			declaration := "const " + objectName + " = " + object.code + ";"
			if member.Computed {
				keyLines := e.lowerControlExpression(member.Property, func(property controlValue) []string {
					key := e.temporaryIdentifier()
					target := receiver.withControlValue(member.Property, controlAtomic(key))
					return append([]string{"const " + key + " = " + property.code + ";"}, target.controlAssignmentValue(node, continuation)...)
				})
				return append([]string{declaration}, keyLines...)
			}
			return append([]string{declaration}, receiver.controlAssignmentValue(node, continuation)...)
		})
	}
	return e.controlAssignmentValue(node, continuation)
}

func (e emitter) controlAssignmentValue(node *syntax.Binary, continuation continueExpression) []string {
	switch node.Operator {
	case "&&=", "||=", "??=":
		current := e.temporaryIdentifier()
		target := e.expression(node.Left, 0)
		condition := current
		if node.Operator == "||=" {
			condition = "!" + current
		} else if node.Operator == "??=" {
			condition += " == null"
		}
		whenTrue := statementsAsBody(e.lowerControlExpression(node.Right, func(right controlValue) []string {
			return continuation(controlValue{target + " = " + right.code, syntax.Precedence("=")})
		}))
		whenFalse := statementsAsBody(continuation(controlAtomic(current)))
		return []string{"const " + current + " = " + target + ";", "if (" + condition + ") " + whenTrue + " else " + whenFalse}
	default:
		return e.lowerControlExpression(node.Right, func(right controlValue) []string {
			return continuation(e.withControlValue(node.Right, right).emittedControlValue(node))
		})
	}
}

func (e emitter) controlComma(nodes []syntax.Node, continuation continueExpression) []string {
	if len(nodes) == 0 {
		return continuation(controlAtomic("undefined"))
	}
	if len(nodes) == 1 {
		return e.lowerControlExpression(nodes[0], continuation)
	}
	return e.lowerControlExpression(nodes[0], func(value controlValue) []string {
		return append([]string{value.code + ";"}, e.controlComma(nodes[1:], continuation)...)
	})
}

func (e emitter) lowerExpressionSequence(expression syntax.Node, operands []syntax.Node, continuation continueExpression) []string {
	if len(operands) == 0 {
		return continuation(e.emittedControlValue(expression))
	}
	operand, rest := operands[0], operands[1:]
	next := func(value controlValue) []string {
		return e.withControlValue(operand, value).lowerExpressionSequence(expression, rest, continuation)
	}
	if _, array := expression.(*syntax.Array); array {
		if test, conditional := operand.(*syntax.If); conditional {
			return e.lowerArrayElement(test, next)
		}
	}
	return e.lowerControlExpression(operand, func(value controlValue) []string {
		for _, later := range rest {
			if e.containsControlExpression(later) {
				temporary := e.temporaryIdentifier()
				replacement := temporary
				if _, spread := operand.(*syntax.Spread); spread {
					value.code = strings.TrimPrefix(value.code, "...")
					replacement = "..." + temporary
				}
				return append([]string{"const " + temporary + " = " + value.code + ";"}, next(controlAtomic(replacement))...)
			}
		}
		return next(value)
	})
}
