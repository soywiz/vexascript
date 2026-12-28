package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type returnContract struct {
	declared  string
	value     string
	label     string
	async     bool
	inferred  *returnInference
	yield     *yieldInference
	yieldType string
}

type returnInference struct {
	values []string
}

func (inference *returnInference) result(async bool) string {
	if len(inference.values) == 0 {
		return callableResult("void", async, false)
	}
	result := joinedTypeUnion(inference.values)
	if slices.Contains(inference.values, "any") {
		result = "any"
	}
	if async {
		result = awaitedUtilityType(result)
	}
	return callableResult(result, async, false)
}

func (r *Result) returnValueType(expression syntax.Node, actual, expected string) string {
	switch expression := expression.(type) {
	case nil:
		return "undefined"
	case *syntax.Array:
		elements, _ := tupleElements(expected)
		values := make([]string, len(expression.Elements))
		for i, element := range expression.Elements {
			if _, spread := element.(*syntax.Spread); spread {
				return actual
			}
			var target string
			if i < len(elements) {
				target = elements[i]
			}
			values[i] = r.returnValueType(element, r.Types[element], target)
		}
		return "[" + strings.Join(values, ", ") + "]"
	default:
		// Contextual tuple elements can keep a matching literal even when
		// another element causes the entire return to be rejected.
		if expected != "" && dependsOnLiteral(expected) && r.expressionAssignable(expression, actual, expected) {
			return argumentLiteralName(r.literalSource(expression), actual)
		}
		if member := r.typeMembers[expression]; member.scope != nil && member.name != "" {
			return member.resolvedName(make(map[aliasReference]bool))
		}
		if actual == "" {
			return "unknown"
		}
		return actual
	}
}

func checkedReturnType(name string) bool {
	name = unparenthesizedType(strings.TrimSuffix(name, "?"))
	for _, member := range splitTypeList(name, '|') {
		member = unparenthesizedType(member)
		if element, _, array := arrayType(member); array {
			if !checkedReturnType(element) {
				return false
			}
			continue
		}
		if elements, tuple := tupleElements(member); tuple {
			for _, element := range elements {
				if !checkedReturnType(element) {
					return false
				}
			}
			continue
		}
		switch member {
		case "void", "undefined", "null", "never", "int", "number", "bigint", "long", "string", "boolean":
		default:
			if _, literal := literalPrimitive(member); !literal {
				return false
			}
		}
	}
	return true
}

func (r *Result) callableBody(body *syntax.Block, name syntax.Node, annotation *syntax.Identifier, local *scope, async, generator, declared bool) {
	local.control.generator = generator
	local.control.async = async
	if !r.skipTypeChecks && annotation != nil && generator && !declared {
		expected := local.annotationType(annotation, "unknown")
		wrapped := callableResult(expected, async, true)
		if wrapped == expected {
			if element, _ := iterableElement(wrapped); element != "" {
				expected = element
			} else {
				expected = "unknown"
			}
		}
		if expected != "unknown" {
			local.returns.yieldType = expected
		}
	}
	if !r.skipTypeChecks && annotation != nil && !generator && !declared {
		result := local.annotationType(annotation, "any")
		if predicateResult(result) != "" {
			result = "boolean"
		}
		value := result
		if async {
			value = awaitedType(result)
		}
		_, _, array := arrayType(value)
		label, named := (typeMember{name: annotation.Name, scope: local}).namespaceAliasLabel()
		if checkedReturnType(value) || array || named && primitiveAssignmentType(value) {
			local.returns = returnContract{declared: result, value: value, label: label, async: async}
		}
	}
	if body == nil {
		return
	}
	r.trackScope(body, local)
	r.statements(body.Body, local)
	if local.returns.required() && !r.statementsExit(body.Body, false) {
		r.addIssue(name, "MYL2013", "Not all code paths return a value")
	}
}

func (r *Result) canUseCallableSignature(body *syntax.Block, contract returnContract) bool {
	if !r.exportTypesOnly || contract.inferred != nil || contract.yield != nil {
		return false
	}
	// Bodies may contribute shared declarations, import value types or runtime
	// warnings even when their return types are known.
	local := true
	syntax.WalkNodes(body, func(node syntax.Node) bool {
		if !local {
			return false
		}
		switch node := node.(type) {
		case *syntax.Class, *syntax.Enum, *syntax.Interface, *syntax.Namespace, *syntax.Import, *syntax.AnnotationStatement:
			local = false
		case *syntax.Function:
			local = node.ReceiverType == nil
		case *syntax.Variable:
			local = node.ReceiverType == nil
		case *syntax.Call:
			local = !node.DynamicImport()
		case *syntax.Identifier:
			local = !strings.Contains(node.Name, "typeof ") && !strings.Contains(node.Name, "import(")
		case *syntax.Binary:
			left, _ := integerDivisionLiterals(node)
			local = left == nil
		}
		return local
	}, nil)
	return local
}

func (contract returnContract) required() bool {
	if contract.value == "" || strings.HasSuffix(contract.value, "?") {
		return false
	}
	for _, member := range splitTypeList(contract.value, '|') {
		if member == "void" || member == "undefined" {
			return false
		}
	}
	return true
}

func (r *Result) checkReturn(statement *syntax.Expression, actual string, contract returnContract) {
	if inference := contract.inferred; inference != nil {
		inference.values = append(inference.values, r.returnValueType(statement.Expression, actual, ""))
	}
	r.checkReturnValue(statement, statement.Expression, actual, contract)
}

func (r *Result) checkReturnValue(location, expression syntax.Node, actual string, contract returnContract) {
	if contract.value == "" {
		return
	}
	if expression == nil {
		if contract.required() {
			r.addIssue(location, "MYL2014", "A function whose declared return type is neither 'undefined' nor 'void' must return a value")
		}
		return
	}
	// Const assertions preserve a narrower literal on the expression member.
	if name := r.typeMembers[expression].name; name != "" && name != actual {
		if _, literal := literalPrimitive(name); literal {
			actual = name
		}
	}
	if actual == "never" || actual == "unknown" || assignable(actual, contract.declared) ||
		r.expressionAssignable(expression, actual, contract.value) {
		return
	}
	if contract.async && r.expressionAssignable(nil, awaitedUtilityType(actual), contract.value) {
		return
	}
	if _, tuple := tupleElements(strings.TrimSuffix(contract.value, "?")); tuple {
		if _, literal := expression.(*syntax.Array); literal {
			actual = r.returnValueType(expression, actual, contract.value)
		}
	}
	for _, member := range splitTypeList(awaitedUtilityType(actual), '|') {
		if !checkedReturnType(member) && member != "object" && member != "null" &&
			r.classes[member].Declaration == nil && r.Interfaces[member] == nil {
			return
		}
	}
	label := optionalTypeLabel(contract.declared)
	if contract.label != "" {
		label = contract.label
	}
	actual = r.typeMembers[expression].diagnosticLabel(actual)
	r.addIssue(location, "MYL2015", "Type '%s' is not assignable to return type '%s'", actual, label)
}

func (r *Result) statementsExit(nodes []syntax.Node, followedByExit bool) bool {
	for _, node := range nodes {
		if r.statementExits(node) {
			return true
		}
		if _, branch := node.(*syntax.BranchStatement); branch {
			return false
		}
	}
	return followedByExit
}

func literalTrue(node syntax.Node) bool {
	literal, known := node.(*syntax.Literal)
	return known && literal.Kind == syntax.BooleanLiteral && literal.Value == true
}

func loopHasEscapingBranch(body syntax.Node) bool {
	escaping := false
	nestedTargets := 0
	var labels []string
	syntax.WalkNodes(body, func(node syntax.Node) bool {
		if escaping {
			return false
		}
		switch node := node.(type) {
		case *syntax.Arrow, *syntax.FunctionValue, *syntax.Function, *syntax.Class:
			return false
		case *syntax.BranchStatement:
			if node.Label != nil {
				escaping = !slices.Contains(labels, node.Label.Name)
			} else {
				escaping = node.Kind == syntax.BreakStatement && nestedTargets == 0
			}
			return false
		case *syntax.Label:
			labels = append(labels, node.Label.Name)
		case *syntax.ForEach, *syntax.ForLoop, *syntax.While, *syntax.DoWhile, *syntax.Switch:
			nestedTargets++
		}
		return true
	}, func(node syntax.Node) {
		switch node.(type) {
		case *syntax.Label:
			labels = labels[:len(labels)-1]
		case *syntax.ForEach, *syntax.ForLoop, *syntax.While, *syntax.DoWhile, *syntax.Switch:
			nestedTargets--
		}
	})
	return escaping
}

func (r *Result) switchCoversLiteralType(statement *syntax.Switch) bool {
	cases := make(map[string]bool)
	for _, branch := range statement.Cases {
		if literal := r.comparedFlowType(branch.Test); literal != "" {
			cases[literal] = true
		}
	}
	name := r.Types[statement.Discriminant]
	if member := r.typeMembers[statement.Discriminant]; member.scope != nil && member.name != "" {
		name = member.resolvedName(make(map[aliasReference]bool))
	}
	if optional, present := strings.CutSuffix(name, "?"); present {
		name = unparenthesizedType(optional) + " | undefined"
	}
	cases["boolean"] = cases["true"] && cases["false"]
	return !slices.ContainsFunc(splitTypeList(name, '|'), func(value string) bool { return !cases[value] })
}

func (r *Result) statementExits(node syntax.Node) bool {
	switch node := node.(type) {
	case *syntax.Expression:
		return node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement || r.statementExits(node.Expression)
	case *syntax.Call:
		return r.Types[node] == "never"
	case *syntax.Block:
		return node != nil && r.statementsExit(node.Body, false)
	case *syntax.If:
		return r.statementExits(node.ThenBranch) && r.statementExits(node.ElseBranch)
	case *syntax.Conditional:
		return r.statementExits(node.Consequent) && r.statementExits(node.Alternate)
	case *syntax.Comma:
		return slices.ContainsFunc(node.Expressions, r.statementExits)
	case *syntax.Binary:
		return r.statementExits(node.Left) || node.Operator != "&&" && node.Operator != "||" && node.Operator != "??" && r.statementExits(node.Right)
	case *syntax.Match:
		hasFallback := false
		for _, arm := range node.Arms {
			if !r.statementExits(arm.Body) {
				return false
			}
			hasFallback = hasFallback || arm.Condition == nil && arm.Pattern == nil
		}
		return hasFallback
	case *syntax.While:
		return literalTrue(node.Condition) && !loopHasEscapingBranch(node.Body)
	case *syntax.DoWhile:
		return r.statementExits(node.Body) || literalTrue(node.Condition) && !loopHasEscapingBranch(node.Body)
	case *syntax.ForLoop:
		return (node.Condition == nil || literalTrue(node.Condition)) && !loopHasEscapingBranch(node.Body)
	case *syntax.Switch:
		hasFallback := false
		nextCaseExits := false
		for _, branch := range slices.Backward(node.Cases) {
			hasFallback = hasFallback || branch.Test == nil
			nextCaseExits = r.statementsExit(branch.Consequent, nextCaseExits)
			if !nextCaseExits {
				return false
			}
		}
		return hasFallback || r.switchCoversLiteralType(node)
	case *syntax.Try:
		return r.statementExits(node.FinallyBlock) ||
			r.statementExits(node.TryBlock) && (node.CatchClause == nil || r.statementExits(node.CatchClause.Body))
	case *syntax.Label:
		return r.statementExits(node.Body)
	case *syntax.With:
		return r.statementExits(node.Body)
	default:
		return false
	}
}
