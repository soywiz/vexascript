package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/internal/syntax"
)

type controlFlowContext struct {
	labels       *controlFlowLabel
	inLoop       bool
	inSwitch     bool
	allowsReturn bool
	generator    bool
	async        bool
}

type controlFlowLabel struct {
	name  string
	loop  bool
	outer *controlFlowLabel
}

func (flow controlFlowContext) label(name string) *controlFlowLabel {
	for current := flow.labels; current != nil; current = current.outer {
		if current.name == name {
			return current
		}
	}
	return nil
}

func labelsLoop(node syntax.Node) bool {
	switch node := node.(type) {
	case *syntax.ForEach, *syntax.ForLoop, *syntax.While, *syntax.DoWhile:
		return true
	case *syntax.Label:
		return labelsLoop(node.Body)
	default:
		return false
	}
}

func (r *Result) checkControlBranch(branch *syntax.BranchStatement, flow controlFlowContext) {
	continuing := branch.Kind == syntax.ContinueStatement
	if label := branch.Label; label != nil {
		target := flow.label(label.Name)
		if target == nil {
			r.addIssue(label, "MYL2000", "Undefined statement label '%s'", label.Name)
		} else if continuing && !target.loop {
			r.addIssue(label, "MYL2000", "Illegal 'continue' target '%s' because the label does not reference a loop", label.Name)
		}
	} else if continuing && !flow.inLoop {
		r.addIssue(branch, "MYL2000", "Illegal 'continue' statement outside of a loop")
	} else if !continuing && !flow.inLoop && !flow.inSwitch {
		r.addIssue(branch, "MYL2000", "Illegal 'break' statement outside of a loop or switch")
	}
}

func (r *Result) checkReturnContext(statement *syntax.Expression, scope *scope) {
	if scope.functionDepth == 0 && !scope.control.allowsReturn {
		r.addIssue(statement, "MYL2000", "Illegal 'return' outside of a function")
	}
}

func (r *Result) checkSwitchCases(statement *syntax.Switch) {
	if r.skipTypeChecks {
		return
	}
	sawDefault := false
	for i, clause := range statement.Cases {
		if clause.Test == nil {
			if sawDefault {
				r.addIssue(clause, "MYL2012", "Switch statement cannot contain multiple default clauses")
			}
			sawDefault = true
		}
		if i+1 < len(statement.Cases) && len(clause.Consequent) > 0 && !slices.ContainsFunc(clause.Consequent, preventsSwitchFallthrough) {
			r.addIssue(clause, "MYL2018", "Switch case falls through to the next case; add 'break', 'return', 'throw', or 'continue' to make control flow explicit")
		}
	}
}

func preventsSwitchFallthrough(node syntax.Node) bool {
	switch node := node.(type) {
	case *syntax.BranchStatement:
		return true
	case *syntax.Expression:
		return node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement ||
			node.Kind == syntax.ExpressionStatement && preventsSwitchFallthrough(node.Expression)
	case *syntax.Block:
		return slices.ContainsFunc(node.Body, preventsSwitchFallthrough)
	case *syntax.If:
		return preventsSwitchFallthrough(node.ThenBranch) && preventsSwitchFallthrough(node.ElseBranch)
	case *syntax.Conditional:
		return preventsSwitchFallthrough(node.Consequent) && preventsSwitchFallthrough(node.Alternate)
	case *syntax.Try:
		return node.FinallyBlock != nil && preventsSwitchFallthrough(node.FinallyBlock) ||
			preventsSwitchFallthrough(node.TryBlock) && (node.CatchClause == nil || preventsSwitchFallthrough(node.CatchClause.Body))
	case *syntax.With:
		return preventsSwitchFallthrough(node.Body)
	case *syntax.Label:
		return preventsSwitchFallthrough(node.Body)
	case *syntax.Comma:
		return slices.ContainsFunc(node.Expressions, preventsSwitchFallthrough)
	case *syntax.Binary:
		return node.Kind == syntax.BinaryExpression && (preventsSwitchFallthrough(node.Left) ||
			node.Operator != "&&" && node.Operator != "||" && node.Operator != "??" && preventsSwitchFallthrough(node.Right))
	}
	return false
}
