package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
