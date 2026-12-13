package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/internal/syntax"
)

type returnContract struct {
	declared string
	value    string
	async    bool
	promise  *promiseReturnInference
	yield    *yieldInference
}

type yieldInference struct {
	element string
}

func (inference *yieldInference) observe(value string, delegated bool) {
	if delegated {
		if element, _, array := arrayType(value); array {
			value = element
		} else if _, arguments := typeReference(value); len(arguments) > 0 {
			value = arguments[0]
		} else {
			value = "any"
		}
	}
	if inference.element == "" {
		inference.element = value
	} else if inference.element != value {
		if numeric(inference.element) && numeric(value) {
			inference.element = "number"
		} else {
			inference.element = "any"
		}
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
	if !r.skipTypeChecks && annotation != nil && !generator && !declared {
		result := local.annotationType(annotation, "any")
		value := result
		if async {
			value = awaitedType(result)
		}
		if checkedReturnType(value) {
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
	if contract.promise != nil {
		contract.promise.observe(actual)
	}
	if contract.value == "" {
		return
	}
	if statement.Expression == nil {
		if contract.required() {
			r.addIssue(statement, "MYL2014", "A function whose declared return type is neither 'undefined' nor 'void' must return a value")
		}
		return
	}
	if actual == "never" || actual == "unknown" || assignable(actual, contract.declared) ||
		r.expressionAssignable(statement.Expression, actual, contract.value) ||
		contract.async && assignable(awaitedType(actual), contract.value) {
		return
	}
	for _, member := range splitTypeList(awaitedType(actual), '|') {
		if !checkedReturnType(member) && member != "object" && member != "null" &&
			r.classes[member].Declaration == nil && r.Interfaces[member] == nil {
			return
		}
	}
	r.addIssue(statement, "MYL2015", "Type '%s' is not assignable to return type '%s'", actual, contract.declared)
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
