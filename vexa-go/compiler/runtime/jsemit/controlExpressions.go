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

func (e *emitter) prepareControlFlow(program *syntax.Program) {
	e.control = &controlEmission{names: make(map[string]bool), arrowBodies: make(map[*syntax.Arrow]string)}
	syntax.Walk(program, func(node syntax.Node) {
		if identifier, ok := node.(*syntax.Identifier); ok {
			e.control.names[identifier.Name] = true
		}
	})
	for index := len(program.Body) - 1; index >= 0; index-- {
		syntax.Walk(program.Body[index], func(node syntax.Node) {
			if arrow, ok := node.(*syntax.Arrow); ok && e.containsControlValue(arrow.Body) {
				bodyEmitter := e.withOptionalAssignmentScope()
				body := bodyEmitter.controlValue(arrow.Body, returning)
				if declaration := bodyEmitter.optionalAssignmentDeclaration(); declaration != "" {
					body = append([]string{declaration}, body...)
				}
				e.control.arrowBodies[arrow] = controlBlock(body)
			}
		})
	}
}

func (e emitter) containsControlValue(root syntax.Node) bool {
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

func controlBody(lines []string) string {
	if len(lines) == 1 {
		return lines[0]
	}
	return controlBlock(lines)
}

func returning(value controlValue) []string { return []string{"return " + value.code + ";"} }

func (e emitter) controlTemporary() string {
	for {
		name := fmt.Sprintf("__vexa_control_%d", e.control.next)
		e.control.next++
		if !e.control.names[name] {
			e.control.names[name] = true
			return name
		}
	}
}

func (e emitter) controlStatement(node syntax.Node) (string, bool) {
	if e.control == nil {
		return "", false
	}
	switch node := node.(type) {
	case *syntax.Variable:
		if name, simple := node.Name.(*syntax.Identifier); simple && node.Initializer != nil && e.containsControlValue(node.Initializer) {
			binding := e.bindingName(name)
			lines := e.controlValue(node.Initializer, func(value controlValue) []string {
				return []string{binding + " = " + value.code + ";"}
			})
			return "let " + binding + ";\n" + strings.Join(lines, "\n"), true
		}
	case *syntax.Expression:
		if match, ok := node.Expression.(*syntax.Match); ok && node.Kind == syntax.ExpressionStatement && matchSubjectInline(match) {
			return e.matchChain(match, e.inlineMatchSubject(match), e.matchStatement), true
		}
		if node.Expression != nil && e.containsControlValue(node.Expression) {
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
				return strings.Join(e.controlValue(node.Expression, continuation), "\n"), true
			}
		}
	case *syntax.If:
		if e.containsControlValue(node.Condition) {
			lines := e.controlValue(node.Condition, func(condition controlValue) []string {
				code := "if (" + condition.code + ") " + e.statement(node.ThenBranch)
				if node.ElseBranch != nil {
					code += " else " + e.statement(node.ElseBranch)
				}
				return []string{code}
			})
			return strings.Join(lines, "\n"), true
		}
	case *syntax.While:
		if e.containsControlValue(node.Condition) {
			body := e.statement(node.Body)
			iteration := e.controlValue(node.Condition, func(condition controlValue) []string {
				return []string{"if (!" + wrap(condition.code, condition.precedence, 14) + ") break;", body}
			})
			return "while (true) " + controlBlock(iteration), true
		}
	case *syntax.ForEach:
		if _, prepared := e.controlValues[node.Iterable]; !prepared && e.containsControlValue(node.Iterable) {
			lines := e.controlValue(node.Iterable, func(iterable controlValue) []string {
				return []string{e.withControlValue(node.Iterable, iterable).statement(node)}
			})
			return strings.Join(lines, "\n"), true
		}
	}
	return "", false
}

func conditionalArrayElement(condition, value syntax.Node) syntax.Node {
	branch := func(elements ...syntax.Node) syntax.Node {
		array := &syntax.Array{Base: syntax.Base{Kind: syntax.ArrayLiteral}, Elements: elements}
		return &syntax.Expression{Base: syntax.Base{Kind: syntax.ExpressionStatement}, Expression: array}
	}
	test := &syntax.If{Base: syntax.Base{Kind: syntax.IfStatement}, Condition: condition,
		ThenBranch: branch(value), ElseBranch: branch()}
	return &syntax.Spread{Base: syntax.Base{Kind: syntax.SpreadExpression}, Argument: test}
}

func (e emitter) controlValue(expression syntax.Node, continuation continueExpression) []string {
	switch node := expression.(type) {
	case *syntax.Expression:
		if node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement {
			return []string{e.statement(node)}
		}
		return e.controlValue(node.Expression, continuation)
	case *syntax.BranchStatement:
		return []string{e.statement(node)}
	case *syntax.If:
		return e.controlValue(node.Condition, func(condition controlValue) []string {
			whenTrue := controlBody(e.controlBranch(node.ThenBranch, continuation))
			whenFalse := controlBody(e.controlBranch(node.ElseBranch, continuation))
			return []string{"if (" + condition.code + ") " + whenTrue + " else " + whenFalse}
		})
	case *syntax.Match:
		emit := func(subject string) string {
			chain := e.matchChain(node, subject, func(body syntax.Node) string {
				return controlBody(e.matchValueBranch(body, continuation))
			})
			if len(node.Arms) != 0 {
				last := node.Arms[len(node.Arms)-1]
				if last.Condition != nil || last.Pattern != nil {
					chain += " else " + controlBody(continuation(controlAtomic("undefined")))
				}
			}
			return chain
		}
		if matchSubjectInline(node) {
			return []string{emit(e.inlineMatchSubject(node))}
		}
		if e.matchNeedsOuterScope(node) {
			return e.controlValue(node.Subject, func(value controlValue) []string {
				name := unusedIdentifierName(node, "__vexa_match_subject")
				return []string{controlBlock([]string{"const " + name + " = " + value.code + ";", emit(name)})}
			})
		}
	}
	if !e.containsControlValue(expression) {
		return continuation(e.emittedControlValue(expression))
	}
	switch node := expression.(type) {
	case *syntax.Binary:
		if node.Kind == syntax.AssignmentExpression {
			return e.controlAssignment(node, continuation)
		}
		if node.Operator == "&&" || node.Operator == "||" || node.Operator == "??" {
			return e.logicalControlValue(node, continuation)
		}
		return e.orderedControlValue(node, []syntax.Node{node.Left, node.Right}, continuation)
	case *syntax.Call:
		return e.controlCall(node, continuation)
	case *syntax.New:
		return e.orderedControlValue(node, append([]syntax.Node{node.Callee}, node.Args...), continuation)
	case *syntax.Conditional:
		return e.controlValue(node.Test, func(condition controlValue) []string {
			whenTrue := controlBody(e.controlValue(node.Consequent, continuation))
			whenFalse := controlBody(e.controlValue(node.Alternate, continuation))
			return []string{"if (" + condition.code + ") " + whenTrue + " else " + whenFalse}
		})
	case *syntax.Unary:
		return e.orderedControlValue(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.Update:
		return e.orderedControlValue(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.Range:
		return e.orderedControlValue(node, []syntax.Node{node.Start, node.End}, continuation)
	case *syntax.Assertion:
		return e.orderedControlValue(node, []syntax.Node{node.Expression}, continuation)
	case *syntax.NonNull:
		return e.orderedControlValue(node, []syntax.Node{node.Expression}, continuation)
	case *syntax.Spread:
		return e.orderedControlValue(node, []syntax.Node{node.Argument}, continuation)
	case *syntax.NamedArgument:
		return e.orderedControlValue(node, []syntax.Node{node.Value}, continuation)
	case *syntax.PropertyReference:
		return e.orderedControlValue(node, []syntax.Node{node.Object}, continuation)
	case *syntax.Member:
		if node.Computed {
			return e.orderedControlValue(node, []syntax.Node{node.Object, node.Property}, continuation)
		}
		return e.orderedControlValue(node, []syntax.Node{node.Object}, continuation)
	case *syntax.Array:
		// Lower a filter to a spread of zero or one elements before capturing
		// temporaries. Re-emitting the original if would run its effects twice.
		array := *node
		array.Elements = append([]syntax.Node(nil), node.Elements...)
		var elements []syntax.Node
		for index, element := range array.Elements {
			if test, ok := element.(*syntax.If); ok && test.ElseBranch == nil {
				if branch, simple := test.ThenBranch.(*syntax.Expression); simple && branch.Kind == syntax.ExpressionStatement {
					array.Elements[index] = conditionalArrayElement(test.Condition, branch.Expression)
					element = array.Elements[index]
				}
			}
			if base, bare := element.(syntax.Base); !bare || base.Kind != syntax.ArrayHole {
				elements = append(elements, element)
			}
		}
		return e.orderedControlValue(&array, elements, continuation)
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
		return e.orderedControlValue(node, operands, continuation)
	case *syntax.Comma:
		return e.controlComma(node.Expressions, continuation)
	}
	return continuation(e.emittedControlValue(expression))
}

func (e emitter) controlBranch(node syntax.Node, continuation continueExpression) []string {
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
			if code := e.statement(statement); code != "" {
				lines = append(lines, code)
			}
		}
		lines = append(lines, e.controlBranch(body.Body[last], continuation)...)
		return []string{controlBlock(lines)}
	}
	switch node.(type) {
	case *syntax.Expression, *syntax.BranchStatement, *syntax.If:
		return e.controlValue(node, continuation)
	default:
		return append([]string{e.statement(node)}, continuation(controlAtomic("undefined"))...)
	}
}

func (e emitter) logicalControlValue(node *syntax.Binary, continuation continueExpression) []string {
	return e.controlValue(node.Left, func(left controlValue) []string {
		temporary := e.controlTemporary()
		condition := temporary
		switch node.Operator {
		case "||":
			condition = "!" + temporary
		case "??":
			condition += " == null"
		}
		whenTrue := controlBody(e.controlValue(node.Right, continuation))
		whenFalse := controlBody(continuation(controlAtomic(temporary)))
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
		return e.orderedControlValue(call, append(operands, call.Args...), continuation)
	}
	return e.orderedControlValue(call, append([]syntax.Node{call.Callee}, call.Args...), continuation)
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
		return e.controlValue(member.Object, func(object controlValue) []string {
			objectName := e.controlTemporary()
			receiver := e.withControlValue(member.Object, controlAtomic(objectName))
			declaration := "const " + objectName + " = " + object.code + ";"
			if member.Computed {
				keyLines := e.controlValue(member.Property, func(property controlValue) []string {
					key := e.controlTemporary()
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
		current := e.controlTemporary()
		target := e.expression(node.Left, 0)
		condition := current
		if node.Operator == "||=" {
			condition = "!" + current
		} else if node.Operator == "??=" {
			condition += " == null"
		}
		whenTrue := controlBody(e.controlValue(node.Right, func(right controlValue) []string {
			return continuation(controlValue{target + " = " + right.code, syntax.Precedence("=")})
		}))
		whenFalse := controlBody(continuation(controlAtomic(current)))
		return []string{"const " + current + " = " + target + ";", "if (" + condition + ") " + whenTrue + " else " + whenFalse}
	default:
		return e.controlValue(node.Right, func(right controlValue) []string {
			return continuation(e.withControlValue(node.Right, right).emittedControlValue(node))
		})
	}
}

func (e emitter) controlComma(nodes []syntax.Node, continuation continueExpression) []string {
	if len(nodes) == 0 {
		return continuation(controlAtomic("undefined"))
	}
	if len(nodes) == 1 {
		return e.controlValue(nodes[0], continuation)
	}
	return e.controlValue(nodes[0], func(value controlValue) []string {
		return append([]string{value.code + ";"}, e.controlComma(nodes[1:], continuation)...)
	})
}

func (e emitter) orderedControlValue(expression syntax.Node, operands []syntax.Node, continuation continueExpression) []string {
	if len(operands) == 0 {
		return continuation(e.emittedControlValue(expression))
	}
	operand, rest := operands[0], operands[1:]
	return e.controlValue(operand, func(value controlValue) []string {
		for _, next := range rest {
			if e.containsControlValue(next) {
				temporary := e.controlTemporary()
				replacement := temporary
				if _, spread := operand.(*syntax.Spread); spread {
					value.code = strings.TrimPrefix(value.code, "...")
					replacement = "..." + temporary
				}
				withValue := e.withControlValue(operand, controlAtomic(replacement))
				return append([]string{"const " + temporary + " = " + value.code + ";"}, withValue.orderedControlValue(expression, rest, continuation)...)
			}
		}
		return e.withControlValue(operand, value).orderedControlValue(expression, rest, continuation)
	})
}
