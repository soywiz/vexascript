package editor

import (
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func concatenationSegments(node syntax.Node, segments []syntax.Node) []syntax.Node {
	if binary, ok := node.(*syntax.Binary); ok && binary.Operator == "+" {
		segments = concatenationSegments(binary.Left, segments)
		return concatenationSegments(binary.Right, segments)
	}
	return append(segments, node)
}

func templateConcatenation(node *syntax.Binary) []syntax.Node {
	segments := concatenationSegments(node, nil)
	var hasLiteral, hasInterpolation bool
	for _, segment := range segments {
		if literal, ok := segment.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
			hasLiteral = true
		} else {
			hasInterpolation = true
		}
	}
	if hasLiteral && hasInterpolation {
		return segments
	}
	return nil
}

var templateTextEscapes = strings.NewReplacer("\\", "\\\\", "`", "\\`", "${", "\\${")

func (d *Document) stringTemplateAction(source []uint16, expression *syntax.Binary, segments []syntax.Node, position Position) (CodeAction, bool) {
	first, _, ok := d.Program.BoundaryTokens(expression.Range)
	if ok && first.Template != nil && expression.Range.End.Offset <= first.Template.End.Offset {
		return d.templateInterpolationAction(source, segments, position)
	}
	var replacement strings.Builder
	replacement.WriteByte('`')
	for _, segment := range segments {
		if literal, ok := segment.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
			if value, ok := literal.Value.(lexer.Text); ok {
				replacement.WriteString(templateTextEscapes.Replace(value.String()))
			}
			continue
		}
		span := segment.Location()
		if span.Start.Offset >= span.End.Offset || span.End.Offset > len(source) {
			return CodeAction{}, false
		}
		replacement.WriteString("${")
		replacement.WriteString(string(utf16.Decode(source[span.Start.Offset:span.End.Offset])))
		replacement.WriteByte('}')
	}
	replacement.WriteByte('`')
	return d.quickFix("Convert string concatenation to template literal", Edit{LSPRange(expression), replacement.String()}), true
}

func (d *Document) templateInterpolationAction(source []uint16, segments []syntax.Node, position Position) (CodeAction, bool) {
	for _, segment := range segments {
		identifier, ok := segment.(*syntax.Identifier)
		if !ok || identifier.Range.Start.Offset < 1 {
			continue
		}
		start, end := identifier.Range.Start.Offset-1, identifier.Range.End.Offset
		title, replacement := "Add braces to template interpolation", "${"+identifier.Name+"}"
		if source[start] != '$' {
			for start > 0 && unicode.IsSpace(rune(source[start])) {
				start--
			}
			for end < len(source) && unicode.IsSpace(rune(source[end])) {
				end++
			}
			if start == 0 || source[start] != '{' || source[start-1] != '$' || end == len(source) || source[end] != '}' {
				continue
			}
			start--
			end++
			title, replacement = "Remove braces from template interpolation", "$"+identifier.Name
		}
		span := sourceOffsetRange(source, start, end)
		if span.contains(position) {
			return d.quickFix(title, Edit{span, replacement}), true
		}
	}
	return CodeAction{}, false
}
