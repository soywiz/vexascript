// Package syntax parses VexaScript source into the shared CLI AST format.
package syntax

import (
	"errors"
	"math/big"
	"sort"
	"strings"
	"sync"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

// Kind values are the public numeric discriminators in vexa-ts/compiler/syntax/ast.ts.
type Kind int

const (
	IntLiteral                       Kind = 0
	FloatLiteral                     Kind = 1
	BigIntLiteral                    Kind = 2
	LongLiteral                      Kind = 3
	BooleanLiteral                   Kind = 4
	NullLiteral                      Kind = 5
	UndefinedLiteral                 Kind = 6
	MissingExpression                Kind = 7
	IdentifierKind                   Kind = 8
	TypeParameterKind                Kind = 11
	StringLiteral                    Kind = 12
	CharacterLiteral                 Kind = 13
	RegExpLiteral                    Kind = 14
	MatcherBindingPattern            Kind = 15
	CommaExpression                  Kind = 16
	BinaryExpression                 Kind = 17
	RangeExpression                  Kind = 18
	ChainExpression                  Kind = 19
	AssignmentExpression             Kind = 20
	ConditionalExpression            Kind = 21
	AsExpression                     Kind = 22
	SatisfiesExpression              Kind = 23
	NonNullExpression                Kind = 24
	MemberExpression                 Kind = 25
	PropertyReferenceExpression      Kind = 26
	CallExpression                   Kind = 27
	ArrowFunctionExpression          Kind = 28
	FunctionExpression               Kind = 29
	ClassExpression                  Kind = 30
	NewExpression                    Kind = 31
	SpreadExpression                 Kind = 32
	NamedArgumentKind                Kind = 33
	UnaryExpression                  Kind = 34
	UpdateExpression                 Kind = 35
	ArrayHole                        Kind = 36
	ArrayLiteral                     Kind = 37
	ObjectProperty                   Kind = 38
	ObjectSpreadProperty             Kind = 39
	ObjectLiteral                    Kind = 40
	ImportSpecifier                  Kind = 41
	ExportSpecifier                  Kind = 42
	ExportStatement                  Kind = 43
	ImportStatement                  Kind = 44
	FunctionParameter                Kind = 45
	BindingElement                   Kind = 46
	BindingHole                      Kind = 47
	ObjectBindingPattern             Kind = 48
	ArrayBindingPattern              Kind = 49
	VariableStatement                Kind = 50
	VariableDeclaratorKind           Kind = 51
	FunctionStatement                Kind = 52
	AnnotationStatementKind          Kind = 53
	AnnotationApplicationKind        Kind = 54
	ClassFieldMember                 Kind = 55
	ClassMethodMember                Kind = 56
	ClassInitBlockKind               Kind = 57
	ClassPrimaryConstructorParameter Kind = 58
	ClassDelegateKind                Kind = 59
	ClassStatement                   Kind = 60
	InterfacePropertyMember          Kind = 61
	InterfaceMethodMember            Kind = 62
	InterfaceStatement               Kind = 63
	TypeAliasStatement               Kind = 64
	NamespaceStatement               Kind = 65
	EnumMember                       Kind = 66
	EnumStatement                    Kind = 67
	ExpressionStatement              Kind = 68
	EmptyStatement                   Kind = 69
	DebuggerStatement                Kind = 70
	BlockStatement                   Kind = 71
	WhileStatement                   Kind = 72
	WithStatement                    Kind = 73
	LabeledStatement                 Kind = 74
	DoWhileStatement                 Kind = 75
	ForStatement                     Kind = 76
	IfStatement                      Kind = 77
	SwitchCaseKind                   Kind = 78
	SwitchStatement                  Kind = 79
	ReturnStatement                  Kind = 80
	ThrowStatement                   Kind = 81
	DeferStatement                   Kind = 82
	ContinueStatement                Kind = 83
	BreakStatement                   Kind = 84
	CatchClauseKind                  Kind = 85
	TryStatement                     Kind = 86
	JSXElement                       Kind = 87
	JSXFragment                      Kind = 88
	JSXAttributeKind                 Kind = 89
	JSXSpreadAttribute               Kind = 90
	JSXExpressionContainer           Kind = 91
	JSXTextKind                      Kind = 92
	ProgramKind                      Kind = 93
	ArrayComprehension               Kind = 94
	MatchExpression                  Kind = 95
)

type Node interface {
	Location() lexer.Range
}

type Base struct {
	Kind Kind `json:"kind"`
	*AnnotationMetadata
	Range lexer.Range `json:"-"`
}

type AnnotationMetadata struct {
	Annotations []*AnnotationApplication `json:"annotations,omitempty"`
	JSName      *string                  `json:"jsName,omitempty"`
	FilePrivate bool                     `json:"filePrivate,omitempty"`
}

// FilePrivate reports whether a top-level declaration opts out of implicit exports.
func FilePrivate(node Node) bool {
	carrier, ok := node.(interface{ Metadata() *Base })
	return ok && carrier.Metadata().AnnotationMetadata != nil && carrier.Metadata().FilePrivate
}

func (b Base) Location() lexer.Range { return b.Range }

func (b *Base) Metadata() *Base { return b }

func (b Base) JavaScriptName() *string {
	if b.AnnotationMetadata != nil {
		return b.JSName
	}
	return nil
}

type Program struct {
	Base
	Body             []Node   `json:"body"`
	TypeScript       bool     `json:"-"`
	RecoveredErrors  []*Error `json:"-"`
	tokens           *lexer.TokenBuffer
	lazyTokens       *lazyProgramTokens
	importExpression bool
}

type lazyProgramTokens struct {
	once    sync.Once
	source  string
	options lexer.Options
	tokens  *lexer.TokenBuffer
}

func (p *Program) sourceTokens() *lexer.TokenBuffer {
	if p.lazyTokens == nil {
		return p.tokens
	}
	tokens := p.lazyTokens
	tokens.once.Do(func() {
		tokens.tokens, _ = lexer.TokenizeBuffer(tokens.source, tokens.options)
		tokens.source = ""
	})
	return tokens.tokens
}

// MayContainDynamicImports lets graph loading skip discovery when the parser
// saw no import expressions. Synthetic programs still need to be inspected.
func (p *Program) MayContainDynamicImports() bool {
	return (p.tokens == nil && p.lazyTokens == nil) || p.importExpression
}

// BoundaryTokens recovers the first and last lexical tokens covered by a source range.
func (p *Program) BoundaryTokens(span lexer.Range) (first, last lexer.Token, ok bool) {
	allTokens := p.sourceTokens()
	firstIndex := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.Start.Offset
	})
	if firstIndex == allTokens.Len() || allTokens.At(firstIndex).Kind == lexer.EndOfFile {
		return first, last, false
	}
	lastIndex := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.End.Offset
	}) - 1
	return allTokens.At(firstIndex), allTokens.At(max(firstIndex, lastIndex)), true
}

// ParameterClose finds the closing parenthesis of a function's parameter list.
func (p *Program) ParameterClose(nameEnd, bodyStart lexer.Position) (lexer.Token, bool) {
	allTokens := p.sourceTokens()
	first := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= nameEnd.Offset
	})
	depth := 0
	for index := first; index < allTokens.Len(); index++ {
		token := allTokens.At(index)
		if token.Range.Start.Offset >= bodyStart.Offset {
			break
		}
		if token.Kind != lexer.Symbol {
			continue
		}
		switch token.Value.String() {
		case "(":
			depth++
		case ")":
			depth--
			if depth == 0 {
				return token, true
			}
		}
	}
	return lexer.Token{}, false
}

// BinaryOperatorRange identifies the source token between two operands.
func (p *Program) BinaryOperatorRange(binary *Binary) (lexer.Range, bool) {
	allTokens := p.sourceTokens()
	start, end := binary.Left.Location().End.Offset, binary.Right.Location().Start.Offset
	first := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= start
	})
	for index := first; index < allTokens.Len(); index++ {
		token := allTokens.At(index)
		if token.Range.Start.Offset >= end {
			break
		}
		if (token.Kind == lexer.Symbol || token.Kind == lexer.Identifier) && token.Value.String() == binary.Operator {
			return token.Range, true
		}
	}
	return lexer.Range{}, false
}

// IdentifierRange finds a bare type name within a parsed annotation.
func (p *Program) IdentifierRange(span lexer.Range, name string) (lexer.Range, bool) {
	allTokens := p.sourceTokens()
	start := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.Start.Offset
	})
	for index := start; index < allTokens.Len(); index++ {
		token := allTokens.At(index)
		if token.Range.Start.Offset >= span.End.Offset {
			break
		}
		if token.Kind == lexer.Identifier && token.Value.String() == name {
			return token.Range, true
		}
	}
	return lexer.Range{}, false
}

// ImportTypeMemberAt identifies the import type path up to the member at offset.
func (p *Program) ImportTypeMemberAt(span lexer.Range, offset int) (string, []string, lexer.Range) {
	allTokens := p.sourceTokens()
	start := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.Start.Offset
	})
	end := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.End.Offset
	})
	tokens := allTokens.Slice(start, end)
	for i := 0; i+5 < len(tokens) && tokens[i].Range.Start.Offset < offset; i++ {
		if tokens[i].Value.String() != "import" || tokens[i+1].Value.String() != "(" ||
			tokens[i+2].Kind != lexer.String || tokens[i+3].Value.String() != ")" {
			continue
		}
		var members []string
		for member := i + 5; member < len(tokens) && tokens[member-1].Value.String() == "." && tokens[member].Kind == lexer.Identifier; member += 2 {
			token := tokens[member]
			members = append(members, token.Value.String())
			if offset >= token.Range.Start.Offset && offset <= token.Range.End.Offset {
				return tokens[i+2].Value.String(), members, token.Range
			}
		}
	}
	return "", nil, lexer.Range{}
}

func (p *Program) typeTokenBounds(span lexer.Range) (*lexer.TokenBuffer, int, int) {
	allTokens := p.sourceTokens()
	start := sort.Search(allTokens.Len(), func(index int) bool {
		return allTokens.StartAt(index).Offset >= span.Start.Offset
	})
	end := start + sort.Search(allTokens.Len()-start, func(index int) bool {
		return allTokens.StartAt(start+index).Offset >= span.End.Offset
	})
	return allTokens, start, end
}

// TypeTokens returns the lexical tokens covered by a parsed type annotation.
func (p *Program) TypeTokens(span lexer.Range) []lexer.Token {
	allTokens, start, end := p.typeTokenBounds(span)
	return allTokens.Slice(start, end)
}

// TypeIdentifiers returns the identifier tokens in a type annotation.
func (p *Program) TypeIdentifiers(span lexer.Range) []lexer.Token {
	var identifiers []lexer.Token
	for _, token := range p.TypeTokens(span) {
		if token.Kind == lexer.Identifier {
			identifiers = append(identifiers, token)
		}
	}
	return identifiers
}

func typeTokenContains(token lexer.Token, line, column int) bool {
	location := token.Range
	return token.Kind == lexer.Identifier && location.Start.Line == line &&
		location.Start.Column <= column && column <= location.End.Column
}

// TypeIdentifierAt returns the name token at a position inside a type annotation.
func (p *Program) TypeIdentifierAt(span lexer.Range, line, column int) (lexer.Token, bool) {
	for _, token := range p.TypeTokens(span) {
		if typeTokenContains(token, line, column) {
			return token, true
		}
	}
	return lexer.Token{}, false
}

// TypeReferenceAt includes the qualifier before the selected type or value name.
func (p *Program) TypeReferenceAt(span lexer.Range, line, column int) (lexer.Token, string, bool) {
	tokens := p.TypeTokens(span)
	for i, token := range tokens {
		if !typeTokenContains(token, line, column) || token.Value.String() == "typeof" {
			continue
		}
		start := i
		for start >= 2 && tokens[start-1].Value.String() == "." && tokens[start-2].Kind == lexer.Identifier {
			start -= 2
		}
		var names strings.Builder
		for _, part := range tokens[start : i+1] {
			names.WriteString(part.Value.String())
		}
		value := start > 0 && tokens[start-1].Value.String() == "typeof"
		return token, names.String(), value
	}
	return lexer.Token{}, "", false
}

// ObjectTypePropertyRange locates an unambiguous property in a type annotation.
func (p *Program) ObjectTypePropertyRange(span lexer.Range, name string) (lexer.Range, bool) {
	return p.objectTypePropertyRange(span, []string{name}, false)
}

// ObjectTypePropertyPath follows each direct key inside the selected object.
// Read packed tokens in place, even for a very wide type annotation.
func (p *Program) ObjectTypePropertyPath(span lexer.Range, path []string) (lexer.Range, bool) {
	return p.objectTypePropertyRange(span, path, true)
}

func (p *Program) objectTypePropertyRange(span lexer.Range, path []string, direct bool) (lexer.Range, bool) {
	tokens, start, end := p.typeTokenBounds(span)
	if len(path) == 0 || start == end || direct && tokens.TextAt(start).String() != "{" {
		return lexer.Range{}, false
	}
	var location lexer.Range
	found := false
	depth, level := 0, 1
	for i := start; i < end; i++ {
		kind := tokens.KindAt(i)
		if direct && kind == lexer.Symbol {
			switch tokens.TextAt(i).String() {
			case "{", "(", "[":
				depth++
			case "}", ")", "]":
				depth--
				if depth < level {
					return location, found
				}
			}
			continue
		}
		if direct && depth != level || kind != lexer.Identifier || tokens.TextAt(i).String() != path[0] {
			continue
		}
		next := i + 1
		if next < end && tokens.TextAt(next).String() == "?" {
			next++
		}
		if next >= end || tokens.TextAt(next).String() != ":" {
			continue
		}
		if len(path) > 1 {
			if next+1 >= end || tokens.TextAt(next+1).String() != "{" {
				return lexer.Range{}, false
			}
			path = path[1:]
			level++
			i = next
			continue
		}
		if found {
			return lexer.Range{}, false
		}
		location, found = tokens.At(i).Range, true
	}
	return location, found
}

type Identifier struct {
	Base
	Name string `json:"name"`
}

type Literal struct {
	Base
	Value       any  `json:"value"`
	ExplicitInt bool `json:"explicitInt,omitempty"`
}

type BigInt struct{ *big.Int }

func (b BigInt) MarshalJSON() ([]byte, error) {
	return nil, errors.New("Do not know how to serialize a BigInt")
}

type RegExp struct {
	Base
	Pattern string `json:"pattern"`
	Flags   string `json:"flags"`
}

type Array struct {
	Base
	Elements []Node `json:"elements"`
}

type Unary struct {
	Base
	Operator string `json:"operator"`
	Argument Node   `json:"argument"`
}

type Update struct {
	Base
	Operator string `json:"operator"`
	Argument Node   `json:"argument"`
	Prefix   bool   `json:"prefix"`
}

type Binary struct {
	Base
	Operator string `json:"operator"`
	Left     Node   `json:"left"`
	Right    Node   `json:"right"`
}

type Range struct {
	Base
	Start     Node `json:"start"`
	End       Node `json:"end"`
	Exclusive bool `json:"exclusive"`
}

type Member struct {
	Base
	GroupEnd        *lexer.Position `json:"-"`
	Object          Node            `json:"object"`
	Property        Node            `json:"property"`
	Computed        bool            `json:"computed"`
	Optional        bool            `json:"optional,omitempty"`
	NonNullAsserted bool            `json:"nonNullAsserted,omitempty"`
}

func (member *Member) Indices() []Node {
	if comma, ok := member.Property.(*Comma); ok {
		return comma.Expressions
	}
	return []Node{member.Property}
}

// GroupEnd returns the position after the closing parenthesis of a grouped receiver.
func GroupEnd(node Node) *lexer.Position {
	switch n := node.(type) {
	case *Member:
		return n.GroupEnd
	case *Call:
		return n.GroupEnd
	}
	return nil
}

// IsOptionalChain stops at explicit groups, which end short-circuiting.
func IsOptionalChain(node Node) bool {
	for {
		switch n := node.(type) {
		case *Member:
			if n.Optional {
				return true
			}
			node = n.Object
		case *Call:
			if n.Optional {
				return true
			}
			node = n.Callee
		default:
			return false
		}
		if GroupEnd(node) != nil {
			return false
		}
	}
}

// MemberAccessRange locates the operator between a member and its receiver.
func (p *Program) MemberAccessRange(member *Member) (lexer.Range, bool) {
	_, last, found := p.BoundaryTokens(member.Object.Location())
	if !found {
		return lexer.Range{}, false
	}
	start := last.Range.End
	if group := GroupEnd(member.Object); group != nil {
		start = *group
	}
	end := start
	if start.Column < member.Property.Location().Start.Column {
		end.Column++
		end.Offset++
	}
	return lexer.Range{Start: start, End: end}, true
}

type PropertyReference struct {
	Base
	Object   Node        `json:"object"`
	Property *Identifier `json:"property"`
}

type NamedArgument struct {
	Base
	Name  *Identifier `json:"name"`
	Value Node        `json:"value"`
}

type Call struct {
	Base
	GroupEnd               *lexer.Position `json:"-"`
	Callee                 Node            `json:"callee"`
	Args                   []Node          `json:"args"`
	TypeArguments          []*Identifier   `json:"typeArguments,omitempty"`
	Optional               bool            `json:"optional,omitempty"`
	ReceiverBlockShorthand bool            `json:"receiverBlockShorthand,omitempty"`
	TemplateParts          []lexer.Text    `json:"templateParts,omitempty"`
}

type Arrow struct {
	Base
	TypeParameters          []*TypeParameter `json:"typeParameters,omitempty"`
	Parameters              []*Parameter     `json:"parameters"`
	Async                   bool             `json:"async,omitempty"`
	Sync                    bool             `json:"sync,omitempty"`
	ReturnType              *Identifier      `json:"returnType,omitempty"`
	Body                    Node             `json:"body"`
	ContextualObjectLiteral *Object          `json:"contextualObjectLiteral,omitempty"`
	ImplicitParameter       bool             `json:"-"`
}

type Export struct {
	Base
	Declaration     Node              `json:"declaration,omitempty"`
	NamespaceExport *Identifier       `json:"namespaceExport,omitempty"`
	Specifiers      *[]*ExportBinding `json:"specifiers,omitempty"`
	From            *Literal          `json:"from,omitempty"`
	ExportAll       bool              `json:"exportAll,omitempty"`
	Default         bool              `json:"isDefault,omitempty"`
	Assignment      bool              `json:"-"`
	TypeOnly        bool              `json:"typeOnly,omitempty"`
}

type Variable struct {
	Base
	DeclarationKind       string              `json:"declarationKind"`
	Name                  Node                `json:"name"`
	Declared              bool                `json:"declared,omitempty"`
	Delegate              Node                `json:"delegate,omitempty"`
	ReceiverType          *Identifier         `json:"receiverType,omitempty"`
	ReceiverTypeArguments []*Identifier       `json:"receiverTypeArguments,omitempty"`
	TypeParameters        []*TypeParameter    `json:"typeParameters,omitempty"`
	TypeAnnotation        *Identifier         `json:"typeAnnotation,omitempty"`
	Initializer           Node                `json:"initializer,omitempty"`
	Declarations          variableDeclarators `json:"declarations,omitempty"`
	Unchecked             bool                `json:"uncheckedInitialization,omitempty"`
	Accessors             []*Method           `json:"accessors,omitempty"`
}

type Parameter struct {
	Base
	TypeAnnotation *Identifier `json:"typeAnnotation,omitempty"`
	DefaultValue   Node        `json:"defaultValue,omitempty"`
	Name           Node        `json:"name"`
	AccessModifier string      `json:"accessModifier,omitempty"`
	Readonly       bool        `json:"isReadonly,omitempty"`
	Rest           bool        `json:"rest,omitempty"`
	Optional       bool        `json:"optional,omitempty"`
	ThisParameter  bool        `json:"thisParameter,omitempty"`
}

// ValueParameters omits the type-only receiver from calls and emitted JavaScript.
func ValueParameters(parameters []*Parameter) []*Parameter {
	if len(parameters) > 0 && parameters[0].ThisParameter {
		return parameters[1:]
	}
	return parameters
}

type Function struct {
	Base
	DeclarationKind       string           `json:"declarationKind"`
	Name                  *Identifier      `json:"name"`
	Parameters            []*Parameter     `json:"parameters"`
	Body                  *Block           `json:"body"`
	Declared              bool             `json:"declared,omitempty"`
	Async                 bool             `json:"async,omitempty"`
	Sync                  bool             `json:"sync,omitempty"`
	Generator             bool             `json:"generator,omitempty"`
	MissingBody           bool             `json:"missingBody,omitempty"`
	JSInline              *string          `json:"jsInline,omitempty"`
	ReceiverType          *Identifier      `json:"receiverType,omitempty"`
	ReceiverTypeArguments []*Identifier    `json:"receiverTypeArguments,omitempty"`
	Operator              string           `json:"operator,omitempty"`
	TypeParameters        []*TypeParameter `json:"typeParameters,omitempty"`
	ReturnType            *Identifier      `json:"returnType,omitempty"`
	Comments              []lexer.Comment  `json:"-"`
}

type Block struct {
	Base
	Body []Node `json:"body"`
}

type Expression struct {
	Base
	Expression Node `json:"expression,omitempty"`
}

type If struct {
	Base
	Condition  Node `json:"condition"`
	ThenBranch Node `json:"thenBranch"`
	ElseBranch Node `json:"elseBranch,omitempty"`
}

type While struct {
	Base
	Condition Node `json:"condition"`
	Body      Node `json:"body"`
}

type DoWhile struct {
	Base
	Body      Node `json:"body"`
	Condition Node `json:"condition"`
}

type ForEach struct {
	Base
	Body          Node   `json:"body"`
	IsAwait       bool   `json:"isAwait,omitempty"`
	IterationKind string `json:"iterationKind"`
	Iterator      Node   `json:"iterator"`
	Iterable      Node   `json:"iterable"`
	TypeScript    bool   `json:"-"`
}

func (a *AnnotationApplication) DecoratorExpression() Node {
	if a.Expression != nil {
		return a.Expression
	}
	var target Node = a.Name
	for _, part := range a.Path {
		target = &Member{Base: Base{Kind: MemberExpression, Range: lexer.Range{Start: a.Name.Range.Start, End: part.Range.End}}, Object: target, Property: part}
	}
	// The range includes the closing parenthesis even for a zero-argument factory.
	if target.Location().End.Offset == a.Range.End.Offset {
		return target
	}
	return &Call{Base: Base{Kind: CallExpression, Range: lexer.Range{Start: a.Name.Range.Start, End: a.Range.End}}, Callee: target, Args: a.Args, TypeArguments: a.TypeArguments}
}

// AccessorPartner finds the other declaration of the same descriptor.
func (class *Class) AccessorPartner(method *Method) *Method {
	if method.Accessor == "" {
		return nil
	}
	for _, member := range class.Members {
		other, ok := member.(*Method)
		if ok && other.Accessor != "" && other.Accessor != method.Accessor &&
			other.Static == method.Static && other.Name.Name == method.Name.Name {
			return other
		}
	}
	return nil
}
