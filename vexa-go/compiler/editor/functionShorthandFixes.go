package editor

import (
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
