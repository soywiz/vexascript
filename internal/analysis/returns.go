package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type returnContract struct {
	declared  string
	value     string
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

func (r *Result) returnValueType(expression syntax.Node, actual string) string {
	switch expression := expression.(type) {
	case nil:
		return "undefined"
	case *syntax.Array:
		values := make([]string, len(expression.Elements))
		for i, element := range expression.Elements {
			values[i] = r.returnValueType(element, r.Types[element])
		}
		return "[" + strings.Join(values, ", ") + "]"
	default:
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
	switch name {
	case "void", "undefined", "never", "int", "number", "bigint", "long", "string", "boolean":
		return true
	default:
		return false
	}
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
		value := result
		if async {
			value = awaitedType(result)
		}
		_, _, array := arrayType(value)
		if checkedReturnType(value) || array {
			local.returns = returnContract{declared: result, value: value, async: async}
		}
	}
	if body == nil {
		return
	}
	r.trackScope(body, local)
	r.statements(body.Body, local)
	if local.returns.required() && !statementsExit(body.Body, false) {
		r.addIssue(name, "MYL2013", "Not all code paths return a value")
	}
}

func (contract returnContract) required() bool {
	return contract.value != "" && contract.value != "void" && contract.value != "undefined"
}

func (r *Result) checkReturn(statement *syntax.Expression, actual string, contract returnContract) {
	if inference := contract.inferred; inference != nil {
		inference.values = append(inference.values, r.returnValueType(statement.Expression, actual))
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
	if actual == "never" || actual == "unknown" || assignable(actual, contract.declared) ||
		r.expressionAssignable(expression, actual, contract.value) ||
		contract.async && assignable(awaitedType(actual), contract.value) {
		return
	}
	for _, member := range splitTypeList(awaitedType(actual), '|') {
		if !checkedReturnType(member) && member != "object" && member != "null" &&
			r.classes[member].Declaration == nil && r.Interfaces[member] == nil {
			return
		}
	}
	r.addIssue(location, "MYL2015", "Type '%s' is not assignable to return type '%s'", actual, contract.declared)
}

func statementsExit(nodes []syntax.Node, followedByExit bool) bool {
	for _, node := range nodes {
		if statementExits(node) {
			return true
		}
		if _, branch := node.(*syntax.BranchStatement); branch {
			return false
		}
	}
	return followedByExit
}

func statementExits(node syntax.Node) bool {
	switch node := node.(type) {
	case *syntax.Expression:
		return node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement || statementExits(node.Expression)
	case *syntax.Block:
		return node != nil && statementsExit(node.Body, false)
	case *syntax.If:
		return statementExits(node.ThenBranch) && statementExits(node.ElseBranch)
	case *syntax.Conditional:
		return statementExits(node.Consequent) && statementExits(node.Alternate)
	case *syntax.Comma:
		return slices.ContainsFunc(node.Expressions, statementExits)
	case *syntax.Binary:
		return statementExits(node.Left) || node.Operator != "&&" && node.Operator != "||" && node.Operator != "??" && statementExits(node.Right)
	case *syntax.Match:
		hasFallback := false
		for _, arm := range node.Arms {
			if !statementExits(arm.Body) {
				return false
			}
			hasFallback = hasFallback || arm.Condition == nil && arm.Pattern == nil
		}
		return hasFallback
	case *syntax.DoWhile:
		return statementExits(node.Body)
	case *syntax.Switch:
		hasFallback := false
		nextCaseExits := false
		for _, branch := range slices.Backward(node.Cases) {
			hasFallback = hasFallback || branch.Test == nil
			nextCaseExits = statementsExit(branch.Consequent, nextCaseExits)
			if !nextCaseExits {
				return false
			}
		}
		return hasFallback
	case *syntax.Try:
		return statementExits(node.FinallyBlock) ||
			statementExits(node.TryBlock) && (node.CatchClause == nil || statementExits(node.CatchClause.Body))
	case *syntax.Label:
		return statementExits(node.Body)
	case *syntax.With:
		return statementExits(node.Body)
	default:
		return false
	}
}
