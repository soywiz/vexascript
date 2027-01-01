package formatting

import (
	"sort"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type tokenLayout struct {
	skipped      map[int]bool
	replacements map[int]string
	jsx          map[int]lexer.Range
}

func markIncompleteSource(tokens []lexer.Token, starts map[int]separator) {
	for i := 1; i < len(tokens); i++ {
		previous, current := tokens[i-1], tokens[i]
		if lines := current.Range.Start.Line - previous.Range.End.Line; lines > 0 {
			gap := lineBreak
			if lines > 1 {
				gap = blankLine
			}
			starts[current.Range.Start.Offset] = gap
			continue
		}
		if previous.Kind == lexer.Symbol && previous.Value.String() == "}" && current.Kind == lexer.Identifier &&
			(current.Value.String() == "get" || current.Value.String() == "set") {
			starts[current.Range.Start.Offset] = lineBreak
		}
	}
}

func markExpressionSpacing(program *syntax.Program, tokens []lexer.Token, starts map[int]separator, legacyTemplates bool) tokenLayout {
	layout := tokenLayout{make(map[int]bool), make(map[int]string), make(map[int]lexer.Range)}
	firstToken := func(offset int) int {
		return sort.Search(len(tokens), func(i int) bool { return tokens[i].Range.Start.Offset >= offset })
	}
	markToken := func(offset int, value string, gap separator) {
		if index := firstToken(offset); index < len(tokens) && tokens[index].Value.String() == value {
			starts[tokens[index].Range.Start.Offset] = gap
		}
	}
	markBraces := func(open, close int) {
		if open < close && close < len(tokens) && tokens[open].Value.String() == "{" && tokens[close].Value.String() == "}" {
			starts[tokens[open+1].Range.Start.Offset] = spaced
			starts[tokens[close].Range.Start.Offset] = spaced
			if open+1 == close {
				starts[tokens[close].Range.Start.Offset] = joined
			}
		}
	}
	markReceiver := func(receiver *syntax.Identifier, arguments []*syntax.Identifier) {
		if receiver == nil || len(arguments) == 0 {
			return
		}
		open := firstToken(arguments[0].Range.Start.Offset) - 1
		close := firstToken(arguments[len(arguments)-1].Range.End.Offset)
		if open >= 0 && tokens[open].Value.String() == "<" {
			starts[tokens[open].Range.Start.Offset] = joined
			starts[tokens[open+1].Range.Start.Offset] = joined
		}
		if close < len(tokens) && strings.HasPrefix(tokens[close].Value.String(), ">") {
			starts[tokens[close].Range.Start.Offset] = joined
		}
		for _, argument := range arguments {
			markTypeAnnotation(argument, tokens, firstToken, starts, layout)
		}
	}
	markInlineBody := func(body syntax.Node) {
		if _, block := body.(*syntax.Block); !block {
			starts[body.Location().Start.Offset] = joined
		}
	}
	markUnchecked := func(name syntax.Node) {
		if index := firstToken(name.Location().Start.Offset); index > 0 && tokens[index-1].Value.String() == "!" {
			starts[tokens[index-1].Range.Start.Offset] = joined
			starts[name.Location().Start.Offset] = spaced
		}
	}
	syntax.Walk(program, func(node syntax.Node) {
		if annotated, ok := node.(interface{ Metadata() *syntax.Base }); ok && annotated.Metadata().AnnotationMetadata != nil {
			for _, application := range annotated.Metadata().Annotations {
				starts[application.Name.Range.Start.Offset] = joined
				if next := firstToken(application.Range.End.Offset); next < len(tokens) {
					starts[tokens[next].Range.Start.Offset] = lineBreak
				}
			}
		}
		switch node := node.(type) {
		case *syntax.Range:
			markToken(node.Start.Location().End.Offset, "...", spaced)
			markToken(node.Start.Location().End.Offset, "..<", spaced)
			starts[node.End.Location().Start.Offset] = spaced
		case *syntax.Array:
			close := firstToken(node.Range.End.Offset - 1)
			if len(node.Elements) > 0 && !arrayElementIsHole(node.Elements[len(node.Elements)-1]) &&
				close > 0 && close < len(tokens) && tokens[close].Value.String() == "]" &&
				tokens[close-1].Value.String() == "," && len(tokens[close-1].Comments()) == 0 {
				layout.skipped[tokens[close-1].Range.Start.Offset] = true
			}
		case *syntax.Binary:
			if pattern, ok := node.Left.(*syntax.Object); ok && node.Operator == "=" && len(pattern.Properties) > 0 {
				starts[pattern.Properties[0].Location().Start.Offset] = spaced
				markToken(pattern.Range.End.Offset-1, "}", spaced)
			}
		case *syntax.ObjectBinding:
			if len(node.Elements) > 0 {
				starts[node.Elements[0].Location().Start.Offset] = spaced
				markToken(node.Range.End.Offset-1, "}", spaced)
			}
		case *syntax.ArrayBinding:
			if index := firstToken(node.Range.Start.Offset); index > 0 {
				switch tokens[index-1].Value.String() {
				case "const", "let", "var", "val":
					starts[node.Range.Start.Offset] = spaced
				}
			}
			for _, element := range node.Elements {
				if base, ok := element.(syntax.Base); ok && base.Kind == syntax.BindingHole {
					starts[base.Range.Start.Offset] = spaced
				}
			}
		case *syntax.Update:
			if node.Prefix {
				starts[node.Argument.Location().Start.Offset] = joined
			} else {
				markToken(node.Argument.Location().End.Offset, node.Operator, joined)
			}
		case *syntax.PropertyReference:
			markToken(node.Object.Location().End.Offset, "::", joined)
			starts[node.Property.Range.Start.Offset] = joined
		case *syntax.TypeParameter:
			start := firstToken(node.Range.Start.Offset)
			if start > 0 && tokens[start-1].Value.String() == "<" {
				if start > 1 && tokens[start-2].Kind == lexer.Identifier {
					switch tokens[start-2].Value.String() {
					case "async", "fun", "function", "var", "val", "let", "const":
						starts[tokens[start-1].Range.Start.Offset] = spaced
					default:
						starts[tokens[start-1].Range.Start.Offset] = joined
					}
				}
				starts[node.Range.Start.Offset] = joined
			}
			end := firstToken(node.Range.End.Offset)
			if end < len(tokens) && tokens[end].Value.String() == "," {
				end++
			}
			if end < len(tokens) && strings.HasPrefix(tokens[end].Value.String(), ">") {
				starts[tokens[end].Range.Start.Offset] = joined
				if end+1 < len(tokens) && tokens[end+1].Value.String() == "(" {
					starts[tokens[end+1].Range.Start.Offset] = joined
				}
			}
		case *syntax.Parameter:
			if node.Optional {
				markToken(node.Name.Location().End.Offset, "?", joined)
			}
			markTypeAnnotation(node.TypeAnnotation, tokens, firstToken, starts, layout)
		case *syntax.Variable:
			markReceiver(node.ReceiverType, node.ReceiverTypeArguments)
			markTypeAnnotation(node.TypeAnnotation, tokens, firstToken, starts, layout)
			for _, accessor := range node.Accessors {
				starts[accessor.Range.Start.Offset] = lineBreak
				markBody(accessor.Body, starts)
			}
			if node.Unchecked {
				markUnchecked(node.Name)
			}
		case *syntax.Export:
			if node.Specifiers != nil {
				open := firstToken(node.Range.Start.Offset) + 1
				if node.TypeOnly {
					open++
				}
				for i := open + 1; i < len(tokens) && tokens[i].Range.Start.Offset < node.Range.End.Offset; i++ {
					if tokens[i].Kind == lexer.Symbol && tokens[i].Value.String() == "}" {
						markBraces(open, i)
						if tokens[i-1].Value.String() == "," && len(tokens[i-1].Comments()) == 0 {
							layout.skipped[tokens[i-1].Range.Start.Offset] = true
						}
						break
					}
				}
			}
		case *syntax.Object:
			markBraces(firstToken(node.Range.Start.Offset), firstToken(node.Range.End.Offset)-1)
			for _, property := range node.Properties {
				if field, ok := property.(*syntax.ObjectEntry); ok && field.Method {
					markToken(node.Range.End.Offset-1, "}", lineBreak)
					for _, item := range node.Properties {
						starts[item.Location().Start.Offset] = lineBreak
					}
					break
				}
			}
		case *syntax.FunctionValue:
			markBody(node.Body, starts)
			markTypeAnnotation(node.ReturnType, tokens, firstToken, starts, layout)
		case *syntax.Function:
			markReceiver(node.ReceiverType, node.ReceiverTypeArguments)
			markTypeAnnotation(node.ReturnType, tokens, firstToken, starts, layout)
		case *syntax.TypeAlias:
			markTypeAnnotation(node.TargetType, tokens, firstToken, starts, layout)
		case *syntax.Class:
			if node.ExtendsType != nil && len(node.ImplementsTypes) == 0 && len(node.Delegates) == 0 {
				if index := firstToken(node.ExtendsType.Range.Start.Offset); index > 0 && tokens[index-1].Value.String() == ":" {
					offset := tokens[index-1].Range.Start.Offset
					layout.replacements[offset] = "extends"
					starts[offset] = spaced
				}
			}
		case *syntax.PrimaryParameter:
			markTypeAnnotation(node.TypeAnnotation, tokens, firstToken, starts, layout)
			if node.DeclarationKind == "const" {
				index := firstToken(node.Name.Range.Start.Offset)
				if index > 0 && tokens[index-1].Value.String() != "const" {
					layout.replacements[node.Name.Range.Start.Offset] = "const " + tokens[index].Value.String()
				}
			}
		case *syntax.Field:
			markTypeAnnotation(node.TypeAnnotation, tokens, firstToken, starts, layout)
			if node.Unchecked {
				markUnchecked(node.Name)
			}
		case *syntax.Identifier:
			if strings.HasSuffix(node.Name, "?") {
				markToken(node.Range.End.Offset-1, "?", joined)
			}
		case *syntax.Chain:
			for _, op := range node.Operations {
				i := firstToken(op.Location().Start.Offset)
				if i+1 < len(tokens) && tokens[i].Value.String() == ".." {
					starts[tokens[i].Range.Start.Offset] = continuation
					starts[tokens[i+1].Range.Start.Offset] = joined
				}
			}
		case *syntax.Member:
			// Several pairs of parentheses around a single receiver form
			// one grouping. Never strip a pair containing a comment.
			lo := firstToken(node.Range.Start.Offset)
			left, right := firstToken(node.Object.Location().Start.Offset)-1, firstToken(node.Object.Location().End.Offset)
			for left > lo && right+1 < len(tokens) &&
				tokens[left-1].Value.String() == "(" && tokens[left].Value.String() == "(" &&
				tokens[right].Value.String() == ")" && tokens[right+1].Value.String() == ")" &&
				len(tokens[left].Comments()) == 0 && len(tokens[right].Comments()) == 0 {
				layout.skipped[tokens[left].Range.Start.Offset] = true
				layout.skipped[tokens[right].Range.Start.Offset] = true
				left--
				right++
			}
		case *syntax.Conditional:
			for _, part := range []syntax.Node{node.Test, node.Consequent} {
				i := firstToken(part.Location().End.Offset)
				for i < len(tokens) && tokens[i].Value.String() == ")" {
					i++
				}
				if i+1 < len(tokens) && (tokens[i].Value.String() == "?" || tokens[i].Value.String() == ":") {
					starts[tokens[i].Range.Start.Offset] = spaced
					starts[tokens[i+1].Range.Start.Offset] = spaced
				}
			}
		case *syntax.If:
			// Expression branches need a space after the closing parenthesis.
			if statement, ok := node.ThenBranch.(*syntax.Expression); ok && statement.Kind == syntax.ReturnStatement {
				markInlineBody(node.ThenBranch)
			}
		case *syntax.While:
			markInlineBody(node.Body)
		case *syntax.ForEach:
			markInlineBody(node.Body)
		case *syntax.ForLoop:
			for _, expression := range []syntax.Node{node.Condition, node.Update} {
				if expression != nil {
					starts[expression.Location().Start.Offset] = spaced
				}
			}
			if index := firstToken(node.Body.Location().Start.Offset); index > 1 && tokens[index-2].Value.String() == ";" {
				starts[tokens[index-1].Range.Start.Offset] = joined
			}
			markInlineBody(node.Body)
		case *syntax.Try:
			previous := node.TryBlock.Location().End.Offset
			if node.CatchClause != nil {
				markToken(previous, "catch", lineBreak)
				previous = node.CatchClause.Location().End.Offset
			}
			if node.FinallyBlock != nil {
				markToken(previous, "finally", lineBreak)
			}
		case *syntax.Match:
			for _, arm := range node.Arms {
				markBody(arm.Body, starts)
			}
			if token := firstToken(node.Range.Start.Offset); !legacyTemplates && token < len(tokens) {
				markToken(tokens[token].Range.End.Offset, "(", spaced)
			}
			markMatch(node, tokens, firstToken, starts, layout)
		case *syntax.Method:
			// Compound accessors start at get/set, after the shared property name.
			if node.Accessor != "" && node.Name != nil && node.Name.Range.Start.Offset < node.Range.Start.Offset {
				if index := firstToken(node.Name.Range.Start.Offset); index > 0 {
					switch tokens[index-1].Value.String() {
					case "var", "let", "val", "const":
						starts[tokens[index-1].Range.Start.Offset] = lineBreak
					}
				}
			}
			markTypeAnnotation(node.ReturnType, tokens, firstToken, starts, layout)
			if node.Operator != "" {
				end := node.Name.Range.End.Offset
				for index := firstToken(node.Name.Range.Start.Offset) + 1; index < len(tokens) && tokens[index].Range.Start.Offset < end; index++ {
					starts[tokens[index].Range.Start.Offset] = joined
				}
				markToken(end, "(", joined)
			}
		case *syntax.New:
			if len(node.TypeArguments) != 0 {
				markTypeArguments(node.Callee, node.TypeArguments, tokens, firstToken, starts)
			}
		case *syntax.Arrow:
			if block, ok := node.Body.(*syntax.Block); ok {
				markBody(block, starts)
			}
			if len(node.Parameters) > 0 && !node.ImplicitParameter {
				start := firstToken(node.Range.Start.Offset)
				if start < len(tokens) && (tokens[start].Value.String() == "sync" || tokens[start].Value.String() == "async") {
					start++
				}
				end := firstToken(node.Parameters[len(node.Parameters)-1].Range.End.Offset)
				if start < len(tokens) && end+1 < len(tokens) && tokens[start].Value.String() == "{" && tokens[end].Value.String() == "->" {
					starts[node.Parameters[0].Range.Start.Offset] = spaced
					starts[tokens[end+1].Range.Start.Offset] = lineBreak
				}
			}
		case *syntax.Call:
			if len(node.TypeArguments) != 0 {
				markTypeArguments(node.Callee, node.TypeArguments, tokens, firstToken, starts)
			}
			if node.TemplateParts != nil {
				if index := firstToken(node.Callee.Location().End.Offset); index < len(tokens) {
					starts[tokens[index].Range.Start.Offset] = joined
				}
			} else {
				markTrailingLambda(node, tokens, firstToken, starts, layout)
			}
		case *syntax.JSX, *syntax.Fragment:
			span := node.Location()
			layout.jsx[span.Start.Offset] = span
		}
	})
	return layout
}

func markTypeAnnotation(annotation *syntax.Identifier, tokens []lexer.Token, firstToken func(int) int, starts map[int]separator, layout tokenLayout) {
	if annotation == nil || !strings.ContainsAny(annotation.Name, "<{") && !strings.Contains(annotation.Name, " extends ") {
		return
	}
	start := firstToken(annotation.Range.Start.Offset)
	end := firstToken(annotation.Range.End.Offset)
	// As in the TypeScript formatter, use the parser's canonical type text.
	// Keep the token path for comments and a closing angle fused with '='.
	if end > start && tokens[end-1].Range.End.Offset == annotation.Range.End.Offset {
		canReplace := true
		for _, token := range tokens[start+1 : end] {
			if len(token.Comments()) != 0 {
				canReplace = false
				break
			}
		}
		if canReplace {
			layout.replacements[tokens[start].Range.Start.Offset] = annotation.Name
			for _, token := range tokens[start+1 : end] {
				layout.skipped[token.Range.Start.Offset] = true
			}
			return
		}
	}
	for i := start; i < end; i++ {
		token := tokens[i]
		if token.Kind != lexer.Symbol {
			continue
		}
		switch value := token.Value.String(); value {
		case "<":
			if i != start {
				starts[token.Range.Start.Offset] = joined
			}
			starts[tokens[i+1].Range.Start.Offset] = joined
		case ">", ">>", ">>>":
			starts[token.Range.Start.Offset] = joined
		case ">=", ">>=", ">>>=":
			if token.Range.End.Offset == annotation.Range.End.Offset+1 {
				starts[token.Range.Start.Offset] = joined
				layout.replacements[token.Range.Start.Offset] = strings.TrimSuffix(value, "=") + " ="
				starts[tokens[i+1].Range.Start.Offset] = spaced
			}
		}
	}
}

func markTrailingLambda(call *syntax.Call, tokens []lexer.Token, firstToken func(int) int, starts map[int]separator, layout tokenLayout) {
	if call.Optional || len(call.Args) == 0 {
		return
	}
	lambda, ok := call.Args[len(call.Args)-1].(*syntax.Arrow)
	if !ok {
		return
	}
	begin := firstToken(lambda.Range.Start.Offset)
	brace := begin
	if lambda.Async || lambda.Sync {
		brace++
	}
	if begin == 0 || brace >= len(tokens) || tokens[brace].Value.String() != "{" {
		return
	}
	end := firstToken(lambda.Range.End.Offset)
	if end >= len(tokens) || tokens[end].Value.String() != ")" || tokens[end].Range.End.Offset != call.Range.End.Offset {
		return
	}
	before, after := tokens[begin-1], tokens[end]
	if len(before.Comments()) != 0 || len(after.Comments()) != 0 {
		return
	}
	switch before.Value.String() {
	case ",":
		layout.replacements[before.Range.Start.Offset] = ")"
	case "(":
		if len(call.TypeArguments) != 0 {
			return
		}
		layout.skipped[before.Range.Start.Offset] = true
	default:
		return
	}
	layout.skipped[after.Range.Start.Offset] = true
	starts[lambda.Range.Start.Offset] = spaced
}

func markTypeArguments(callee syntax.Node, arguments []*syntax.Identifier, tokens []lexer.Token, firstToken func(int) int, starts map[int]separator) {
	start := firstToken(callee.Location().End.Offset)
	end := firstToken(arguments[len(arguments)-1].Range.End.Offset)
	for i := start; i <= end && i < len(tokens); i++ {
		if tokens[i].Kind == lexer.Symbol {
			switch tokens[i].Value.String() {
			case "<", ">", ">>", ">>>":
				starts[tokens[i].Range.Start.Offset] = joined
				if tokens[i].Value.String() == "<" && i+1 < len(tokens) {
					starts[tokens[i+1].Range.Start.Offset] = joined
				}
			case "(":
				if i == end {
					starts[tokens[i].Range.Start.Offset] = joined
				}
			}
		}
	}
	if end+1 < len(tokens) && tokens[end+1].Value.String() == "(" {
		starts[tokens[end+1].Range.Start.Offset] = joined
	}
}

func arrayElementIsHole(element syntax.Node) bool {
	base, ok := element.(syntax.Base)
	return ok && base.Kind == syntax.ArrayHole
}

func markMatch(node *syntax.Match, tokens []lexer.Token, firstToken func(int) int, starts map[int]separator, layout tokenLayout) {
	start := firstToken(node.Range.Start.Offset)
	if node.Subject != nil {
		start = firstToken(node.Subject.Location().End.Offset)
	}
	for start < len(tokens) && (tokens[start].Kind != lexer.Symbol || tokens[start].Value.String() != "{") {
		start++
	}
	start++
	for _, arm := range node.Arms {
		if start >= len(tokens) {
			return
		}
		starts[tokens[start].Range.Start.Offset] = lineBreak
		_, conditionPattern := arm.Condition.(*syntax.Is)
		if arm.Pattern != nil || conditionPattern {
			body := firstToken(arm.Body.Location().Start.Offset)
			for i := start; i < body; i++ {
				if tokens[i].Kind != lexer.Symbol {
					continue
				}
				switch tokens[i].Value.String() {
				case "{":
					starts[tokens[i+1].Range.Start.Offset] = spaced
				case "}":
					starts[tokens[i].Range.Start.Offset] = spaced
				}
			}
		}
		start = firstToken(arm.Body.Location().End.Offset)
		if start < len(tokens) && tokens[start].Kind == lexer.Symbol && (tokens[start].Value.String() == "," || tokens[start].Value.String() == ";") {
			if len(tokens[start].Comments()) == 0 {
				layout.skipped[tokens[start].Range.Start.Offset] = true
			}
			start++
		}
	}
}
