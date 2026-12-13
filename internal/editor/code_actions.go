package editor

import (
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type CodeActionCommand struct {
	Title     string                    `json:"title"`
	Command   string                    `json:"command"`
	Arguments []DependencyInstallTarget `json:"arguments,omitempty"`
}

type CodeAction struct {
	Title       string             `json:"title"`
	Kind        string             `json:"kind"`
	Edit        WorkspaceEdit      `json:"edit,omitzero"`
	Diagnostics []json.RawMessage  `json:"diagnostics,omitempty"`
	Command     *CodeActionCommand `json:"command,omitempty"`
}

type ActionDiagnostic struct {
	Source, Message string
	Code            any
	Data            json.RawMessage
	Range           Range
	wire            json.RawMessage
}

func (d *ActionDiagnostic) UnmarshalJSON(input []byte) error {
	type diagnostic ActionDiagnostic
	if err := json.Unmarshal(input, (*diagnostic)(d)); err != nil {
		return err
	}
	return d.wire.UnmarshalJSON(input)
}

func (d *Document) quickFix(title string, edits ...Edit) CodeAction {
	return CodeAction{Title: title, Kind: "quickfix", Edit: WorkspaceEdit{Changes: map[string][]Edit{d.URI: edits}}}
}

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

func (d *Document) returnTypeFix(name *syntax.Identifier, body *syntax.Block, async bool, position Position) *CodeAction {
	if name == nil || body == nil || d.Analysis == nil {
		return nil
	}
	close, ok := d.Program.ParameterClose(name.Range.End, body.Range.Start)
	if !ok {
		return nil
	}
	selection := FromSourceRange(lexer.Range{Start: name.Range.Start, End: close.Range.End})
	if !selection.contains(position) {
		return nil
	}
	inferred := d.Analysis.InferredReturnType(body, async)
	if inferred == "" {
		return nil
	}
	if async {
		inferred = "Promise<" + inferred + ">"
	}
	annotation := ": " + inferred
	action := d.quickFix("Add explicit return type '"+annotation+"'", Edit{Range{selection.End, selection.End}, annotation})
	return &action
}

func (d *Document) functionBodyFix(source []uint16, node syntax.Node, name *syntax.Identifier, body *syntax.Block, accessor string, point Position) *CodeAction {
	if body == nil || len(body.Body) != 1 {
		return nil
	}
	returned, ok := body.Body[0].(*syntax.Expression)
	if !ok || returned.Kind != syntax.ReturnStatement || returned.Expression == nil {
		return nil
	}
	start := name.Range.End.Offset
	bodyStart, bodyEnd := body.Range.Start.Offset, body.Range.End.Offset
	if bodyEnd <= bodyStart || bodyStart < start {
		return nil
	}
	header := lexer.Range{Start: node.Location().Start, End: name.Range.Start}
	accessorToken, explicit := d.Program.IdentifierRange(header, "get")
	getter := accessor == "get"
	getterShorthand := getter && !explicit
	if !getterShorthand {
		close, found := d.Program.ParameterClose(name.Range.End, body.Range.Start)
		if !found {
			return nil
		}
		start = close.Range.End.Offset
	}
	_, previous, found := d.Program.BoundaryTokens(lexer.Range{Start: name.Range.End, End: body.Range.Start})
	shorthand := found && previous.Kind == lexer.Symbol && previous.Value.String() == "=>"
	trigger := LSPRange(returned)
	if shorthand {
		trigger = FromSourceRange(previous.Range)
		bodyStart = previous.Range.Start.Offset
	}
	if !trigger.contains(point) {
		return nil
	}
	value := returned.Expression.Location()
	text := string(utf16.Decode(source[value.Start.Offset:value.End.Offset]))
	suffix := strings.TrimRightFunc(string(utf16.Decode(source[start:bodyStart])), unicode.IsSpace)
	title, replacement := "Convert single-return body to '=>' shorthand", " => "+text
	if shorthand {
		indent := sourceLineIndent(source, node.Location().Start.Offset)
		title = "Convert '=>' shorthand to full body"
		replacement = suffix + " {\n" + indent + "  return " + text + "\n" + indent + "}"
		if getterShorthand {
			title = "Convert getter shorthand to full accessor"
			replacement = "get " + name.Name + "()" + replacement
			start = name.Range.Start.Offset
		}
	} else if getter && explicit {
		title = "Convert full accessor to getter shorthand"
		replacement = name.Name + suffix + replacement
		start = accessorToken.Start.Offset
	}
	action := d.quickFix(title, Edit{sourceOffsetRange(source, start, bodyEnd), replacement})
	return &action
}

func (d *Document) emptyClassFix(source []uint16, node *syntax.Class) *CodeAction {
	start, end := node.Range.Start.Offset, node.Range.End.Offset
	if len(node.Members) != 0 || len(node.InitBlocks) != 0 || end <= start || source[end-1] != '}' {
		return nil
	}
	open := end - 2
	for open >= start && unicode.IsSpace(rune(source[open])) {
		open--
	}
	if open < start || source[open] != '{' {
		return nil
	}
	for open > start && unicode.IsSpace(rune(source[open-1])) {
		open--
	}
	action := d.quickFix("Remove empty class body", Edit{sourceOffsetRange(source, open, end), ""})
	return &action
}

func (d *Document) trailingLambdaFix(source []uint16, callee syntax.Node, typeArgs []*syntax.Identifier, args []syntax.Node, end int) *CodeAction {
	if len(args) == 0 || end == 0 || source[end-1] != ')' {
		return nil
	}
	lambda, ok := args[len(args)-1].(*syntax.Arrow)
	if !ok || lambda.Range.End.Offset >= end {
		return nil
	}
	modifier := ""
	if lambda.Async {
		modifier = "async "
	} else if lambda.Sync {
		modifier = "sync "
	}
	lambdaStart := lambda.Range.Start.Offset
	brace := lambdaStart
	if modifier != "" {
		brace += len(modifier) - 1
	}
	for brace < end && unicode.IsSpace(rune(source[brace])) {
		brace++
	}
	if brace >= end || source[brace] != '{' {
		return nil
	}
	start, replacement := callee.Location().End.Offset, " "+modifier
	if len(args) > 1 {
		start = args[len(args)-2].Location().End.Offset
		if strings.TrimSpace(string(utf16.Decode(source[start:lambda.Range.Start.Offset]))) != "," {
			return nil
		}
		replacement = ") " + modifier
	} else {
		if len(typeArgs) > 0 {
			start = typeArgs[len(typeArgs)-1].Range.End.Offset
		}
		for start < lambdaStart && source[start] != '(' {
			start++
		}
		if strings.TrimSpace(string(utf16.Decode(source[start:lambda.Range.Start.Offset]))) != "(" {
			return nil
		}
	}
	after := strings.TrimSpace(string(utf16.Decode(source[lambda.Range.End.Offset : end-1])))
	if after != "" && after != "," {
		return nil
	}
	action := d.quickFix("Move lambda out of the call parentheses",
		Edit{sourceOffsetRange(source, start, brace), replacement},
		Edit{sourceOffsetRange(source, lambda.Range.End.Offset, end), ""})
	return &action
}

func (d *Document) removeThisFix(member *syntax.Member, position Position) *CodeAction {
	receiver, explicit := member.Object.(*syntax.Identifier)
	property, named := member.Property.(*syntax.Identifier)
	if !explicit || !named || receiver.Name != "this" || member.Computed || !LSPRange(property).contains(position) {
		return nil
	}
	start, end := LSPRange(receiver).Start, LSPRange(property).Start
	edit := Edit{Range{start, end}, ""}
	text := Apply(d.Source, edit)
	updated := Open(d.URI, text)
	if _, id := updated.bindingAt(start); id == nil || updated.Analysis.ReceiverNames[id] != "this" {
		return nil
	}
	action := d.quickFix("Remove 'this.' from '"+property.Name+"'", edit)
	return &action
}

func sourceOffsetRange(source []uint16, start, end int) Range {
	position := Position{}
	var from Position
	for index, unit := range source[:end] {
		if index == start {
			from = position
		}
		if unit == '\n' {
			position.Line++
			position.Character = 0
		} else {
			position.Character++
		}
	}
	if start == end {
		from = position
	}
	return Range{from, position}
}
