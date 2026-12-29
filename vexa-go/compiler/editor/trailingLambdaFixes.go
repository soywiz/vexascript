package editor

import (
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
