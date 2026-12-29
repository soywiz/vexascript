package editor

import (
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) CodeActions(position Position) []CodeAction {
	actions := make([]CodeAction, 0)
	if d == nil || d.Program == nil || d.lexerOptions().TypeScript {
		return actions
	}
	actions = append(actions, d.declarationKeywordActions(position)...)
	source := utf16.Encode([]rune(d.Source))
	var shorthand, returns, trailing, empty, removeThis *CodeAction
	var templateExpression *syntax.Binary
	var templateSegments []syntax.Node
	var shorthandSize, returnSize, templateSize, trailingSize, classSize, memberSize, keywordSize int
	considerReturn := func(name *syntax.Identifier, body *syntax.Block, annotation *syntax.Identifier, async bool, size int) {
		if annotation != nil || returns != nil && size >= returnSize {
			return
		}
		if action := d.returnTypeFix(name, body, async, position); action != nil {
			returns, returnSize = action, size
		}
	}
	var keywordMember syntax.Node
	syntax.Walk(d.Program, func(node syntax.Node) {
		location := LSPRange(node)
		if !location.contains(position) {
			return
		}
		size := rangeSize(location)
		switch node.(type) {
		case *syntax.Method, *syntax.Field:
			if keywordMember == nil || size < keywordSize {
				keywordMember, keywordSize = node, size
			}
		}
		switch node := node.(type) {
		case *syntax.Function:
			if !node.MissingBody {
				considerReturn(node.Name, node.Body, node.ReturnType, node.Async, size)
			}
			if shorthand == nil || size < shorthandSize {
				if action := d.functionBodyFix(source, node, node.Name, node.Body, "", position); action != nil {
					shorthand, shorthandSize = action, size
				}
			}
		case *syntax.Method:
			if node.Accessor != "set" && !node.MissingBody {
				considerReturn(node.Name, node.Body, node.ReturnType, node.Async, size)
			}
			if node.Accessor != "set" && (shorthand == nil || size < shorthandSize) {
				if action := d.functionBodyFix(source, node, node.Name, node.Body, node.Accessor, position); action != nil {
					shorthand, shorthandSize = action, size
				}
			}
		case *syntax.Binary:
			if node.Operator == "+" && (templateExpression == nil || size > templateSize) {
				if segments := templateConcatenation(node); len(segments) > 0 {
					templateExpression, templateSegments, templateSize = node, segments, size
				}
			}
		case *syntax.Call:
			if !node.Optional && (trailing == nil || size < trailingSize) {
				if action := d.trailingLambdaFix(source, node.Callee, node.TypeArguments, node.Args, node.Range.End.Offset); action != nil {
					trailing, trailingSize = action, size
				}
			}
		case *syntax.New:
			if trailing == nil || size < trailingSize {
				if action := d.trailingLambdaFix(source, node.Callee, node.TypeArguments, node.Args, node.Range.End.Offset); action != nil {
					trailing, trailingSize = action, size
				}
			}
		case *syntax.Class:
			if empty == nil || size < classSize {
				if action := d.emptyClassFix(source, node); action != nil {
					empty, classSize = action, size
				}
			}
		case *syntax.Member:
			if removeThis == nil || size < memberSize {
				if action := d.removeThisFix(node, position); action != nil {
					removeThis, memberSize = action, size
				}
			}
		}
	})
	var template *CodeAction
	if templateExpression != nil {
		if action, ok := d.stringTemplateAction(source, templateExpression, templateSegments, position); ok {
			template = &action
		}
	}
	for _, action := range []*CodeAction{shorthand, returns, template, trailing, empty} {
		if action != nil {
			actions = append(actions, *action)
		}
	}
	actions = append(actions, d.matchCodeActions(source, position)...)
	if action, ok := d.memberKeywordAction(keywordMember); ok {
		actions = append(actions, action)
	}
	if removeThis != nil {
		actions = append(actions, *removeThis)
	}
	if _, identifier := d.bindingAt(position); identifier != nil && d.Analysis.ReceiverNames[identifier] == "this" {
		start := LSPRange(identifier).Start
		actions = append(actions, d.quickFix("Add 'this.' to '"+identifier.Name+"'", Edit{Range{start, start}, "this."}))
	}
	return actions
}
