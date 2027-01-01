package syntax

import (
	"bytes"
	"encoding/json"
)

type matcherBindingPreview struct {
	Base
	Name           *Identifier `json:"name"`
	TypeAnnotation *Identifier `json:"typeAnnotation,omitempty"`
}

type matcherBinaryPreview struct {
	Binary
	Relational bool `json:"matcherRelational,omitempty"`
	Combinator bool `json:"matcherCombinator,omitempty"`
}

type matcherRestPreview struct {
	Spread
	Wildcard bool `json:"matcherWildcard"`
}

func (p *Pattern) preview() Node {
	switch p.Kind {
	case PatternLiteral, PatternExpression, PatternSpread:
		return p.Operand
	case PatternType:
		return p.Type
	case PatternHole:
		return Base{Kind: ArrayHole}
	case PatternRest:
		return &matcherRestPreview{Spread: Spread{Base: Base{Kind: SpreadExpression}, Argument: Base{Kind: MissingExpression}}, Wildcard: true}
	case PatternBinding:
		return &matcherBindingPreview{Base: Base{Kind: MatcherBindingPattern}, Name: p.Name, TypeAnnotation: p.Type}
	case PatternCompare:
		return &matcherBinaryPreview{Binary: Binary{Base: Base{Kind: BinaryExpression}, Operator: p.Operator,
			Left: Base{Kind: MissingExpression}, Right: p.Operand}, Relational: true}
	case PatternLogical:
		operator := "&&"
		if p.Operator == "or" {
			operator = "||"
		}
		return &matcherBinaryPreview{Binary: Binary{Base: Base{Kind: BinaryExpression}, Operator: operator,
			Left: p.Elements[0].preview(), Right: p.Elements[1].preview()}, Combinator: true}
	case PatternArray:
		elements := make([]Node, len(p.Elements))
		for i, child := range p.Elements {
			elements[i] = child.preview()
		}
		return &Array{Base: Base{Kind: ArrayLiteral}, Elements: elements}
	case PatternObject:
		properties := make([]Node, len(p.Properties))
		for i, field := range p.Properties {
			if field.Spread != nil {
				properties[i] = field.Spread
				continue
			}
			shorthand := field.Pattern.Kind == PatternWildcard
			value := field.KeyNode
			if !shorthand {
				value = field.Pattern.preview()
			}
			properties[i] = &ObjectEntry{Base: Base{Kind: ObjectProperty}, Key: field.KeyNode, Value: value, Shorthand: shorthand, Computed: field.Computed}
		}
		return &Object{Base: Base{Kind: ObjectLiteral}, Properties: properties}
	default:
		return Base{Kind: MissingExpression}
	}
}

func (expression *Is) MarshalJSON() ([]byte, error) {
	return marshalMatchPreview(&Binary{Base: Base{Kind: BinaryExpression}, Operator: expression.Operator,
		Left: expression.Left, Right: expression.Right.preview()})
}

type matchArmPreview struct {
	Condition      Node   `json:"condition,omitempty"`
	Body           Node   `json:"body"`
	DefaultKeyword string `json:"defaultKeyword,omitempty"`
	ExplicitWhen   *bool  `json:"explicitWhen,omitempty"`
	Delimiter      string `json:"delimiter"`
}

type matchSyntaxPreview struct {
	Subject Node              `json:"subject,omitempty"`
	Arms    []matchArmPreview `json:"arms"`
}

type matchBranchPreview struct {
	Base
	MatchSyntax *matchSyntaxPreview `json:"matchSyntax,omitempty"`
	Condition   Node                `json:"condition"`
	ThenBranch  Node                `json:"thenBranch"`
	ElseBranch  Node                `json:"elseBranch,omitempty"`
}

type matchCallPreview struct {
	Base
	MatchSyntax          *matchSyntaxPreview `json:"matchSyntax"`
	Callee               Node                `json:"callee"`
	Args                 []Node              `json:"args"`
	MatchSubjectLowering bool                `json:"matchSubjectLowering"`
}

func (match *Match) MarshalJSON() ([]byte, error) {
	original := &matchSyntaxPreview{Subject: match.Subject, Arms: make([]matchArmPreview, len(match.Arms))}
	subject, identifier := match.Subject.(*Identifier)
	if !identifier && match.Subject != nil {
		subject = &Identifier{Base: Base{Kind: IdentifierKind}, Name: UnusedIdentifierName(match, "__vexa_match_subject")}
	}
	var next Node
	var head *matchBranchPreview
	for i := len(match.Arms) - 1; i >= 0; i-- {
		arm := &match.Arms[i]
		condition := arm.Condition
		if arm.Pattern != nil {
			condition = arm.Pattern.preview()
		}
		body := matchPreviewStatement(arm.Body)
		original.Arms[i] = matchArmPreview{Condition: condition, Body: body, DefaultKeyword: arm.DefaultKeyword, Delimiter: arm.Delimiter}
		if condition == nil {
			next = body
			continue
		}
		original.Arms[i].ExplicitWhen = &arm.ExplicitWhen
		if subject != nil {
			condition = &Binary{Base: Base{Kind: BinaryExpression}, Operator: "is", Left: subject, Right: condition}
			body = matchPreviewBindings(arm.Pattern, subject, body)
		}
		head = &matchBranchPreview{Base: Base{Kind: IfStatement}, Condition: condition, ThenBranch: body, ElseBranch: next}
		next = head
	}
	if head == nil {
		head = &matchBranchPreview{Base: Base{Kind: IfStatement},
			Condition: &Literal{Base: Base{Kind: BooleanLiteral}, Value: true}, ThenBranch: next}
	}
	if match.Subject == nil || identifier {
		head.MatchSyntax = original
		return marshalMatchPreview(head)
	}
	arrow := &Arrow{Base: Base{Kind: ArrowFunctionExpression}, Body: head,
		Parameters: []*Parameter{{Base: Base{Kind: FunctionParameter}, Name: subject}}}
	return marshalMatchPreview(&matchCallPreview{Base: Base{Kind: CallExpression}, MatchSyntax: original, Callee: arrow,
		Args: []Node{match.Subject}, MatchSubjectLowering: true})
}

func marshalMatchPreview(node Node) ([]byte, error) {
	var output bytes.Buffer
	encoder := json.NewEncoder(&output)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(node)
	return output.Bytes(), err
}

func matchPreviewStatement(body Node) Node {
	switch body := body.(type) {
	case *Block, *Expression, *BranchStatement:
		return body
	default:
		return &Expression{Base: Base{Kind: ExpressionStatement}, Expression: body}
	}
}

func matchPreviewBindings(pattern *Pattern, subject Node, body Node) Node {
	declarations := pattern.BindingDeclarations(subject)
	if len(declarations) == 0 {
		return body
	}
	if block, ok := body.(*Block); ok {
		declarations = append(declarations, block.Body...)
	} else {
		declarations = append(declarations, body)
	}
	return &Block{Base: Base{Kind: BlockStatement}, Body: declarations}
}

// BindingDeclarations constructs the declarations introduced by a match arm.
func (pattern *Pattern) BindingDeclarations(value Node) []Node {
	var declarations []Node
	switch pattern.Kind {
	case PatternBinding:
		return []Node{&Variable{Base: Base{Kind: VariableStatement}, DeclarationKind: "val",
			Name: pattern.Name, TypeAnnotation: pattern.Type, Initializer: value}}
	case PatternObject:
		for _, field := range pattern.Properties {
			if field.Spread == nil && !field.Computed && field.Pattern.Kind != PatternWildcard {
				_, identifier := field.KeyNode.(*Identifier)
				property := &Member{Base: Base{Kind: MemberExpression}, Object: value, Property: field.KeyNode, Computed: !identifier}
				declarations = append(declarations, field.Pattern.BindingDeclarations(property)...)
			}
		}
	case PatternArray:
		afterRest := false
		for i, element := range pattern.Elements {
			if element.Kind == PatternRest {
				afterRest = true
				continue
			}
			if element.Kind == PatternHole || element.Kind == PatternSpread {
				continue
			}
			var index Node = &Literal{Base: Base{Kind: IntLiteral}, Value: i}
			if afterRest {
				length := &Member{Base: Base{Kind: MemberExpression}, Object: value,
					Property: &Identifier{Base: Base{Kind: IdentifierKind}, Name: "length"}}
				index = &Binary{Base: Base{Kind: BinaryExpression}, Operator: "-", Left: length,
					Right: &Literal{Base: Base{Kind: IntLiteral}, Value: len(pattern.Elements) - i}}
			}
			property := &Member{Base: Base{Kind: MemberExpression}, Object: value, Property: index, Computed: true}
			declarations = append(declarations, element.BindingDeclarations(property)...)
		}
	}
	return declarations
}
