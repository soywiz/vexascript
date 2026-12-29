package editor

import (
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type semanticKind int

const (
	semanticKeyword semanticKind = iota
	semanticControl
	semanticModifier
	_
	semanticTypeKeyword
	semanticVariable
	semanticParameter
	semanticFunction
	semanticMethod
	semanticClass
	semanticEnumMember
	semanticProperty
	semanticNamespace
	semanticType
	semanticAnnotation
	semanticNumber
	semanticString
	semanticOperator
	semanticRegexp
	semanticRegexpDelimiter
	semanticRegexpEscape
	semanticRegexpClass
	semanticRegexpSpecial
	semanticRegexpFlag
	semanticJSXAttribute
	semanticStringLiteral
)

func SemanticTokenLegend() map[string][]string {
	return map[string][]string{
		"tokenTypes": {
			"keyword", "keywordControl", "keywordModifier", "keywordFunction", "keywordType",
			"variable", "parameter", "function", "method", "class", "enumMember", "property", "namespace",
			"type", "annotation", "number", "string", "operator", "regexp", "regexpDelimiter", "regexpEscape",
			"regexpCharacterClass", "regexpSpecial", "regexpFlag", "jsxAttribute", "stringLiteral",
		},
		"tokenModifiers": {"deprecated"},
	}
}

type SemanticTokens struct {
	Data []int `json:"data"`
}

func (d *Document) SemanticTokens(selection *Range, resolved bool) SemanticTokens {
	result := SemanticTokens{Data: []int{}}
	if d == nil {
		return result
	}
	options := d.lexerOptions()
	tokens, err := lexer.Tokenize(d.Source, options)
	if err != nil {
		return result
	}
	kinds, deprecated := d.semanticKinds(tokens, resolved && !options.TypeScript)
	var previous Position
	push := func(span lexer.Range, kind semanticKind) {
		start, end := positions(span)
		if end.Character <= start.Character ||
			selection != nil && (compare(end, selection.Start) <= 0 || compare(start, selection.End) >= 0) {
			return
		}
		line, column := start.Line-previous.Line, start.Character
		if line == 0 {
			column -= previous.Character
		}
		modifiers := 0
		if deprecated[span] {
			modifiers = 1
		}
		result.Data = append(result.Data, line, column, end.Character-start.Character, int(kind), modifiers)
		previous = start
	}

	for index := 0; index < len(tokens); index++ {
		token := tokens[index]
		if token.Kind == lexer.RegExp {
			pushRegexpTokens(token, push)
			continue
		}
		if token.Kind == lexer.Identifier && token.Value.String() == "var" && index+1 < len(tokens) {
			next := tokens[index+1]
			if next.Kind == lexer.Symbol && next.Value.String() == "!" && next.Range.Start.Offset == token.Range.End.Offset {
				push(lexer.Range{Start: token.Range.Start, End: next.Range.End}, semanticModifier)
				index++
				continue
			}
		}
		kind, known := kinds[token.Range]
		if !known {
			kind, known = lexicalSemanticKind(token)
		}
		if known {
			push(token.Range, kind)
		}
	}
	return result
}

// SliceSemanticTokens returns the encoded tokens that intersect a range.
func SliceSemanticTokens(tokens SemanticTokens, selection Range) SemanticTokens {
	result := SemanticTokens{Data: []int{}}
	var start, previous Position
	for index := 0; index+4 < len(tokens.Data); index += 5 {
		entry := tokens.Data[index : index+5]
		if entry[0] == 0 {
			start.Character += entry[1]
		} else {
			start = Position{Line: start.Line + entry[0], Character: entry[1]}
		}
		if compare(start, selection.End) >= 0 {
			break
		}
		end := Position{Line: start.Line, Character: start.Character + entry[2]}
		if compare(end, selection.Start) <= 0 {
			continue
		}
		line, column := start.Line-previous.Line, start.Character
		if line == 0 {
			column -= previous.Character
		}
		result.Data = append(result.Data, line, column, entry[2], entry[3], entry[4])
		previous = start
	}
	return result
}

func positions(span lexer.Range) (Position, Position) {
	return Position{span.Start.Line, span.Start.Column}, Position{span.End.Line, span.End.Column}
}

func (d *Document) semanticKinds(tokens []lexer.Token, resolved bool) (map[lexer.Range]semanticKind, map[lexer.Range]bool) {
	kinds := make(map[lexer.Range]semanticKind)
	deprecated := make(map[lexer.Range]bool)
	if resolved && d.Analysis != nil {
		for node, binding := range d.Analysis.Bindings {
			kind := semanticVariable
			switch binding.Kind {
			case "parameter":
				kind = semanticParameter
			case "function":
				kind = semanticFunction
			case "method":
				kind = semanticMethod
			case "class":
				kind = semanticClass
			}
			if kind != semanticVariable {
				kinds[node.Range] = kind
			}
		}
	}
	program := d.Program
	if program == nil && strings.Contains(d.Source, "</") {
		program, _ = syntax.ParseForEditor(d.Source, d.lexerOptions())
	}
	if program == nil {
		return kinds, deprecated
	}

	tokenAt := make(map[int]lexer.Range, len(tokens))
	tokenEndingAt := make(map[int]int, len(tokens))
	for index, token := range tokens {
		tokenAt[token.Range.Start.Offset] = token.Range
		if token.Kind == lexer.Symbol && token.Value.String() == ">" {
			tokenEndingAt[token.Range.End.Offset] = index
		}
	}
	mark := func(name *syntax.Identifier, kind semanticKind) {
		if name != nil {
			kinds[name.Range] = kind
		}
	}
	markBinding := func(binding syntax.Node, kind semanticKind) {
		for _, name := range syntax.BindingIdentifiers(binding) {
			mark(name, kind)
		}
	}
	forNode := func(node syntax.Node) bool {
		if base, ok := node.(interface{ Metadata() *syntax.Base }); ok {
			if data := base.Metadata().AnnotationMetadata; data != nil {
				for _, annotation := range data.Annotations {
					mark(annotation.Name, semanticAnnotation)
				}
			}
		}
		switch n := node.(type) {
		case *syntax.Variable:
			markBinding(n.Name, semanticVariable)
			mark(n.TypeAnnotation, semanticType)
		case *syntax.Parameter:
			markBinding(n.Name, semanticParameter)
			mark(n.TypeAnnotation, semanticType)
		case *syntax.BindingItem:
			if key, ok := n.PropertyName.(*syntax.Identifier); ok && !n.Shorthand && !n.Computed {
				mark(key, semanticProperty)
			}
		case *syntax.PrimaryParameter:
			mark(n.Name, semanticProperty)
			mark(n.TypeAnnotation, semanticType)
		case *syntax.Function:
			mark(n.Name, semanticFunction)
			mark(n.ReturnType, semanticType)
		case *syntax.FunctionValue:
			mark(n.ReturnType, semanticType)
		case *syntax.Method:
			mark(n.Name, semanticMethod)
			mark(n.ReturnType, semanticType)
		case *syntax.Field:
			mark(n.Name, semanticProperty)
			mark(n.TypeAnnotation, semanticType)
		case *syntax.Class:
			mark(n.Name, semanticClass)
		case *syntax.Enum:
			mark(n.Name, semanticClass)
		case *syntax.Enumerator:
			mark(n.Name, semanticEnumMember)
		case *syntax.Interface:
			if resolved {
				mark(n.Name, semanticClass)
				for _, parent := range n.ExtendsTypes {
					mark(parent, semanticClass)
				}
			}
			return false
		case *syntax.Namespace:
			for _, name := range n.Names {
				mark(name, semanticNamespace)
			}
		case *syntax.AnnotationStatement:
			mark(n.Name, semanticAnnotation)
		case *syntax.CatchClause:
			markBinding(n.Parameter, semanticParameter)
			mark(n.TypeAnnotation, semanticType)
		case *syntax.Assertion:
			mark(n.TypeAnnotation, semanticType)
		case *syntax.Import:
			mark(n.DefaultImport, semanticVariable)
			mark(n.NamespaceImport, semanticNamespace)
			for _, binding := range n.Specifiers {
				kind := semanticVariable
				if n.TypeOnly || binding.TypeOnly {
					kind = semanticType
				} else if pascalIdentifier(binding.Imported) {
					kind = semanticClass
				}
				mark(binding.Imported, kind)
				mark(binding.Local, kind)
			}
		case *syntax.Export:
			mark(n.NamespaceExport, semanticNamespace)
			if n.Specifiers != nil {
				for _, binding := range *n.Specifiers {
					mark(binding.Local, semanticVariable)
					mark(binding.Exported, semanticVariable)
				}
			}
		case *syntax.ObjectEntry:
			if id, ok := n.Key.(*syntax.Identifier); ok && !n.Computed {
				kind := semanticProperty
				if n.Method {
					kind = semanticMethod
				}
				mark(id, kind)
			}
		case *syntax.JSXAttribute:
			kinds[tokenAt[n.Range.Start.Offset]] = semanticJSXAttribute
			if literal, ok := n.Value.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
				kinds[tokenAt[literal.Range.Start.Offset]] = semanticStringLiteral
			}
		}
		return true
	}

	// Mark selectors after visiting a call so the usual property classification
	// cannot replace the more specific method classification.
	syntax.WalkNodes(program, forNode, func(node syntax.Node) {
		switch n := node.(type) {
		case *syntax.Method:
			if n.Name.Name == "constructor" {
				for _, parameter := range n.Parameters {
					if parameter.AccessModifier != "" || parameter.Readonly {
						markBinding(parameter.Name, semanticProperty)
					}
				}
			}
		case *syntax.Member:
			if id, ok := n.Property.(*syntax.Identifier); ok && !n.Computed {
				mark(id, semanticProperty)
				if resolved && d.Analysis != nil && hasDeprecatedTag(d.Analysis.MemberDeclaration(n)) {
					deprecated[id.Range] = true
				}
			}
		case *syntax.Call:
			markSemanticCallee(n.Callee, semanticFunction, mark)
		case *syntax.New:
			markSemanticCallee(n.Callee, semanticClass, mark)
		case *syntax.JSX:
			if n.Reference != nil {
				syntax.WalkNodes(n.Reference, func(reference syntax.Node) bool {
					if name, ok := reference.(*syntax.Identifier); ok {
						mark(name, semanticFunction)
					}
					return true
				}, nil)
				if end, closed := tokenEndingAt[n.Range.End.Offset]; closed && !n.SelfClosing {
					markClosingJSX(n.TagName, tokens[:end], kinds)
				}
			}
		}
	})
	return kinds, deprecated
}

var deprecatedTag = regexp.MustCompile(`@deprecated\b`)

func hasDeprecatedTag(declaration syntax.Node) bool {
	var comments []lexer.Comment
	switch node := declaration.(type) {
	case *syntax.Method:
		comments = node.Comments
	case *syntax.InterfaceMethod:
		comments = node.Comments
	}
	return deprecatedTag.MatchString(readDocumentation(comments))
}

func markClosingJSX(tag string, preceding []lexer.Token, kinds map[lexer.Range]semanticKind) {
	parts := strings.Split(tag, ".")
	start := len(preceding) - 2*len(parts) - 1
	if start < 0 || preceding[start].Value.String() != "<" || preceding[start+1].Value.String() != "/" {
		return
	}
	for index, part := range parts {
		if preceding[start+2+2*index].Value.String() != part {
			return
		}
	}
	for index := range parts {
		kinds[preceding[start+2+2*index].Range] = semanticFunction
	}
}

func pascalIdentifier(id *syntax.Identifier) bool {
	return id != nil && id.Name != "" && id.Name[0] >= 'A' && id.Name[0] <= 'Z'
}

func markSemanticCallee(callee syntax.Node, kind semanticKind, mark func(*syntax.Identifier, semanticKind)) {
	switch node := callee.(type) {
	case *syntax.Identifier:
		if pascalIdentifier(node) {
			kind = semanticClass
		}
		mark(node, kind)
	case *syntax.Member:
		if id, ok := node.Property.(*syntax.Identifier); ok && !node.Computed {
			mark(id, semanticMethod)
		}
	}
}

func lexicalSemanticKind(token lexer.Token) (semanticKind, bool) {
	switch token.Kind {
	case lexer.Number:
		return semanticNumber, true
	case lexer.Character:
		if len([]rune(token.Value.String())) == 1 {
			return semanticNumber, true
		}
		return semanticString, true
	case lexer.String:
		return semanticString, true
	case lexer.Symbol:
		switch token.Value.String() {
		case "+", "-", "*", "/", "%", "**", "<<", ">>", ">>>", "<", "<=", ">", ">=", "==", "!=", "===", "!==",
			"&", "|", "^", "&&", "||", "??", "=", "+=", "-=", "%=", "*=", "**=", "/=", "&=", "|=", "^=", "&&=", "||=",
			"??=", "=>", "->", "<=>", "?.", "!.", "::", "<<=", ">>=", ">>>=", "!", "~", "++", "--", "?", ":", "...", "..<", "..":
			return semanticOperator, true
		}
	case lexer.Identifier:
		switch token.Value.String() {
		case "if", "else", "return", "throw", "while", "for", "switch", "case", "match", "when",
			"default", "break", "continue", "do", "try", "catch", "finally", "defer", "new", "in", "is", "and",
			"or", "instanceof", "typeof", "void", "delete", "await", "yield", "debugger", "of":
			return semanticControl, true
		case "readonly", "public", "private", "protected", "static", "abstract", "get", "set", "init", "async",
			"sync", "fun", "fn", "func", "function", "let", "var", "val", "const":
			return semanticModifier, true
		case "declare", "namespace", "enum", "import", "from", "as", "export", "class", "interface", "annotation",
			"type", "infer", "extends", "implements", "override", "keyof", "int", "number", "numeric", "string",
			"boolean", "bigint", "long", "true", "false", "null", "undefined":
			return semanticTypeKeyword, true
		case "this", "super":
			return semanticKeyword, true
		}
		return semanticVariable, true
	}
	return 0, false
}

func pushRegexpTokens(token lexer.Token, push func(lexer.Range, semanticKind)) {
	text := token.Value
	insideClass := false
	bodyEnd := -1
	for index := 1; index < len(text); index++ {
		switch text[index] {
		case '\\':
			index++
		case '[':
			insideClass = true
		case ']':
			insideClass = false
		case '/':
			if !insideClass {
				bodyEnd = index
			}
		}
		if bodyEnd >= 0 {
			break
		}
	}
	if bodyEnd <= 1 {
		push(token.Range, semanticRegexp)
		return
	}
	part := func(start, end int, kind semanticKind) {
		if start >= end {
			return
		}
		left, right := token.Range.Start, token.Range.Start
		left.Offset, left.Column = left.Offset+start, left.Column+start
		right.Offset, right.Column = right.Offset+end, right.Column+end
		push(lexer.Range{Start: left, End: right}, kind)
	}
	part(0, 1, semanticRegexpDelimiter)
	literalStart := 1
	for index := 1; index < bodyEnd; {
		unit := text[index]
		var end int
		var kind semanticKind
		switch {
		case unit == '\\':
			end, kind = min(index+2, bodyEnd), semanticRegexpEscape
		case unit == '[':
			end, kind = regexpClassEnd(text, index+1, bodyEnd), semanticRegexpClass
		case strings.ContainsRune("^$*+?.()|{}", rune(unit)):
			end, kind = index+1, semanticRegexpSpecial
		default:
			index++
			continue
		}
		part(literalStart, index, semanticRegexp)
		part(index, end, kind)
		index, literalStart = end, end
	}
	part(literalStart, bodyEnd, semanticRegexp)
	part(bodyEnd, bodyEnd+1, semanticRegexpDelimiter)
	part(bodyEnd+1, len(text), semanticRegexpFlag)
}

func regexpClassEnd(text lexer.Text, start, end int) int {
	for index := start; index < end; index++ {
		if text[index] == '\\' {
			index++
		} else if text[index] == ']' {
			return index + 1
		}
	}
	return end
}
