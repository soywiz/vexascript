package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
			r.addIssue(label, CodeSemanticError, "Undefined statement label '%s'", label.Name)
		} else if continuing && !target.loop {
			r.addIssue(label, CodeSemanticError, "Illegal 'continue' target '%s' because the label does not reference a loop", label.Name)
		}
	} else if continuing && !flow.inLoop {
		r.addIssue(branch, CodeSemanticError, "Illegal 'continue' statement outside of a loop")
	} else if !continuing && !flow.inLoop && !flow.inSwitch {
		r.addIssue(branch, CodeSemanticError, "Illegal 'break' statement outside of a loop or switch")
	}
}

func (r *Result) checkReturnContext(statement *syntax.Expression, scope *scope) {
	if scope.functionDepth == 0 && !scope.control.allowsReturn {
		r.addIssue(statement, CodeSemanticError, "Illegal 'return' outside of a function")
	}
}

func (r *Result) checkSwitchCases(statement *syntax.Switch) {
	if r.skipTypeChecks {
		return
	}
	addIssue := func(clause *syntax.SwitchCase, code, message string) {
		r.Issues = append(r.Issues, Issue{
			Code: code, Message: message, Range: clause.Location(),
			EditorRange: &lexer.Range{Start: clause.Location().Start, End: clause.HeaderEnd},
		})
	}
	sawDefault := false
	for i, clause := range statement.Cases {
		if clause.Test == nil {
			if sawDefault {
				addIssue(clause, CodeDuplicateSwitchDefault, "Switch statement cannot contain multiple default clauses")
			}
			sawDefault = true
		}
		if i+1 < len(statement.Cases) && len(clause.Consequent) > 0 && !slices.ContainsFunc(clause.Consequent, r.statementStopsFlow) {
			addIssue(clause, CodeSwitchCaseFallthrough, "Switch case falls through to the next case; add 'break', 'return', 'throw', or 'continue' to make control flow explicit")
		}
	}
}

func (r *Result) statementStopsFlow(node syntax.Node) bool {
	switch node := node.(type) {
	case *syntax.BranchStatement:
		return true
	case *syntax.Expression:
		return node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement ||
			node.Kind == syntax.ExpressionStatement && r.statementStopsFlow(node.Expression)
	case *syntax.Block:
		return slices.ContainsFunc(node.Body, r.statementStopsFlow)
	case *syntax.If:
		return r.statementStopsFlow(node.ThenBranch) && r.statementStopsFlow(node.ElseBranch)
	case *syntax.Conditional:
		return r.statementStopsFlow(node.Consequent) && r.statementStopsFlow(node.Alternate)
	case *syntax.Try:
		return node.FinallyBlock != nil && r.statementStopsFlow(node.FinallyBlock) ||
			r.statementStopsFlow(node.TryBlock) && (node.CatchClause == nil || r.statementStopsFlow(node.CatchClause.Body))
	case *syntax.With:
		return r.statementStopsFlow(node.Body)
	case *syntax.Label:
		return r.statementStopsFlow(node.Body)
	case *syntax.Comma:
		return slices.ContainsFunc(node.Expressions, r.statementStopsFlow)
	case *syntax.Binary:
		return node.Kind == syntax.BinaryExpression && (r.statementStopsFlow(node.Left) ||
			node.Operator != "&&" && node.Operator != "||" && node.Operator != "??" && r.statementStopsFlow(node.Right))
	}
	return r.statementExits(node)
}
