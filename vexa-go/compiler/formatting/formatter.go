// Package formatting formats the native parser's supported VexaScript syntax.
package formatting

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type separator int

const (
	joined separator = iota
	spaced
	lineBreak
	continuation
	blankLine
	sourceBlankLine
)

func Format(source string) (string, error) {
	options := lexer.Options{JSX: true}
	program, _ := syntax.ParseForFormatting(source, options)
	tokens, err := lexer.Tokenize(source, options)
	if err != nil {
		return "", err
	}
	text := utf16.Encode([]rune(source))
	separators := make(map[int]separator)
	var layout tokenLayout
	imports := make(map[int]*syntax.Import)
	if program != nil {
		markStatements(program.Body, true, separators)
		layout = markExpressionSpacing(program, tokens, separators, strings.Contains(source, "`"))
		for _, statement := range program.Body {
			if decl, ok := statement.(*syntax.Import); ok && len(decl.Specifiers) > 0 {
				imports[decl.Location().Start.Offset] = decl
			}
		}
	} else {
		markIncompleteSource(tokens, separators)
	}

	var output strings.Builder
	var previous string
	var beforePrevious string
	depth := 0
	afterUnary := false
	afterTopic := false
	for index := 0; index < len(tokens); index++ {
		token := tokens[index]
		if layout.skipped[token.Range.Start.Offset] {
			continue
		}
		separator, marked := separators[token.Range.Start.Offset]
		if separator == sourceBlankLine {
			// Leading comments belong to the statement. Count only the gap
			// before the first comment, preserving mandatory declaration gaps.
			separator = blankLine
			if comments := token.Comments(); len(comments) > 0 && index > 0 &&
				comments[0].Range.Start.Line <= tokens[index-1].Range.End.Line+1 {
				separator = lineBreak
			}
		}
		for i, comment := range token.Comments() {
			kind := lineBreak
			if i == 0 && separator == blankLine {
				kind = blankLine
			}
			gap(&output, kind, depth)
			output.WriteString(comment.Value.String())
		}
		if token.Kind == lexer.EndOfFile {
			break
		}
		span := token.Range
		raw := false
		if template := token.Template; template != nil {
			span = lexer.Range{Start: template.Start, End: template.End}
			raw = true
		} else if element, exists := layout.jsx[span.Start.Offset]; exists {
			span, raw = element, true
		}
		if raw {
			// Preserve literal text, including JSX text nodes and the parts of a
			// template that the lexer expands into synthetic concatenations.
			for index+1 < len(tokens) && tokens[index+1].Range.Start.Offset < span.End.Offset {
				index++
			}
		}
		value := lexer.Text(text[span.Start.Offset:span.End.Offset]).String()
		if replacement, exists := layout.replacements[span.Start.Offset]; exists {
			value = replacement
		}
		if token.Kind == lexer.Symbol && value == "}" {
			depth--
		}
		if len(token.Comments()) > 0 {
			separator = lineBreak
		} else if afterTopic && (value == "[" || value == "(") {
			separator = joined
		} else if !marked {
			separator = spacing(previous, value, beforePrevious, afterUnary)
		}
		gap(&output, separator, depth)
		if decl := imports[span.Start.Offset]; decl != nil {
			if rendered, last, ok := namedImport(decl, text, tokens, index); ok {
				output.WriteString(rendered)
				index = last
				beforePrevious, previous = "from", tokens[last].Value.String()
				afterUnary = false
				continue
			}
		}
		output.WriteString(value)
		if token.Kind == lexer.Symbol && value == "{" {
			depth++
		}
		afterUnary = !afterTopic && token.Kind == lexer.Symbol && unary(previous, value)
		afterTopic = token.Kind == lexer.Topic
		beforePrevious, previous = previous, value
	}
	formatted := strings.TrimRight(output.String(), "\n\r \t")
	if program == nil {
		return formatted, nil
	}
	return verifyFormat(program, formatted, options)
}

func verifyFormat(before *syntax.Program, formatted string, options lexer.Options) (string, error) {
	after, err := syntax.Parse(formatted, options)
	if err != nil {
		return "", err
	}
	originalAST, err := comparisonAST(before)
	if err != nil {
		return "", err
	}
	formattedAST, err := comparisonAST(after)
	if err != nil {
		return "", err
	}
	if !bytes.Equal(originalAST, formattedAST) {
		return "", errors.New("Formatting changed the parsed program")
	}
	return formatted, nil
}

func comparisonAST(program *syntax.Program) ([]byte, error) {
	// The public AST JSON rejects bigint values. Compare their decimal spelling
	// inside the formatter while retaining the literal kind in the AST.
	syntax.Walk(program, func(node syntax.Node) {
		if literal, ok := node.(*syntax.Literal); ok {
			if value, ok := literal.Value.(syntax.BigInt); ok {
				literal.Value = value.String()
			}
		}
	})
	return json.Marshal(program)
}

func markStatements(nodes []syntax.Node, topLevel bool, starts map[int]separator) {
	var previous syntax.Node
	for _, statement := range nodes {
		if previous != nil {
			location := statement.Location()
			gap := lineBreak
			_, previousImport := previous.(*syntax.Import)
			_, currentImport := statement.(*syntax.Import)
			switch {
			case topLevel && currentImport:
			case topLevel && (previousImport || separatesTopLevel(previous) || separatesTopLevel(statement)):
				gap = blankLine
			case location.Start.Line > previous.Location().End.Line+1:
				gap = sourceBlankLine
			}
			starts[location.Start.Offset] = gap
		}
		markBody(statement, starts)
		previous = statement
	}
}

func separatesTopLevel(node syntax.Node) bool {
	switch node.(type) {
	case *syntax.Function, *syntax.Class, *syntax.Interface, *syntax.Enum:
		return true
	}
	return false
}

func markBody(node syntax.Node, starts map[int]separator) {
	switch node := node.(type) {
	case *syntax.Block:
		markStatements(node.Body, false, starts)
	case *syntax.Export:
		markBody(node.Declaration, starts)
	case *syntax.Function:
		markBody(node.Body, starts)
	case *syntax.Namespace:
		markBody(node.Body, starts)
	case *syntax.Class:
		for _, member := range node.Members {
			starts[member.Location().Start.Offset] = lineBreak
			markBody(member, starts)
		}
		for _, init := range node.InitBlocks {
			starts[init.Location().Start.Offset] = lineBreak
			markBody(init.Body, starts)
		}
	case *syntax.Method:
		markBody(node.Body, starts)
	case *syntax.If:
		markBody(node.ThenBranch, starts)
		markBody(node.ElseBranch, starts)
	case *syntax.While:
		markBody(node.Body, starts)
	case *syntax.With:
		markBody(node.Body, starts)
	case *syntax.ForEach:
		markBody(node.Body, starts)
	case *syntax.ForLoop:
		markBody(node.Body, starts)
	}
}

func gap(b *strings.Builder, kind separator, depth int) {
	if kind == continuation {
		kind = lineBreak
		depth++
	}
	if b.Len() == 0 {
		b.WriteString(strings.Repeat("  ", max(0, depth)))
		return
	}
	if kind == joined {
		return
	}
	last := b.String()
	if strings.HasSuffix(last, "\n") {
		if kind == blankLine && !strings.HasSuffix(last, "\n\n") {
			b.WriteByte('\n')
		}
		b.WriteString(strings.Repeat("  ", max(0, depth)))
		return
	}
	switch kind {
	case spaced:
		b.WriteByte(' ')
	case lineBreak, blankLine:
		b.WriteByte('\n')
		if kind == blankLine {
			b.WriteByte('\n')
		}
		b.WriteString(strings.Repeat("  ", max(0, depth)))
	}
}

func spacing(previous, current, beforePrevious string, afterUnary bool) separator {
	switch {
	case previous == "{", current == "}":
		return lineBreak
	case previous == "|>":
		return spaced
	case current == ";":
		return joined
	case previous == ";":
		return lineBreak
	case previous == "," && current == ",":
		return spaced
	case afterUnary:
		if (previous == "+" || previous == "-") && strings.HasPrefix(current, previous) {
			return spaced
		}
		return joined
	case previous == "," && current == "...":
		return spaced
	case previous == "...", current == "...":
		return joined
	case current == ":", current == ".", current == "?.", current == "!.", current == ",", current == ")", current == "]":
		return joined
	case current == "{" && (previous == "." || previous == "?." || previous == "!."):
		return spaced
	case previous == ".", previous == "?.", previous == "!.", previous == "(", previous == "[":
		return joined
	case previous == ":":
		return spaced
	case current == "(":
		switch previous {
		case ",", "=>", "if", "while", "for", "switch", "catch", "return", "typeof", "void", "delete":
			return spaced
		}
		if syntax.Precedence(previous) == 0 {
			return joined
		}
	case current == "[":
		if previous == ")" || previous == "]" || previous == "?." {
			return joined
		}
		if beforePrevious != "" && syntax.Precedence(previous) == 0 && previous != "return" && previous != "in" && previous != "of" && previous != "," {
			return joined
		}
	}
	return spaced
}

func unary(previous, current string) bool {
	switch current {
	case "!", "~":
		return true
	case "+", "-":
		switch previous {
		case "", "return", "(", "[", ",", ":", "in", "of", "{", "|>":
			return true
		}
		return syntax.Precedence(previous) > 0
	}
	return false
}
