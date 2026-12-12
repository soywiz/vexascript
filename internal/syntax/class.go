package syntax

import "github.com/soywiz/vexascript/internal/lexer"

type Class struct {
	Base
	Name              *Identifier         `json:"name"`
	Members           []Node              `json:"members"`
	Declared          bool                `json:"declared,omitempty"`
	TypeParameters    []*TypeParameter    `json:"typeParameters,omitempty"`
	ExtendsType       *Identifier         `json:"extendsType,omitempty"`
	ImplementsTypes   []*Identifier       `json:"implementsTypes,omitempty"`
	PrimaryParameters []*PrimaryParameter `json:"primaryConstructorParameters,omitempty"`
	ExtendsArguments  []Node              `json:"extendsArguments,omitempty"`
	Comments          []lexer.Comment     `json:"-"`
}

type PrimaryParameter struct {
	Base
	TypeAnnotation  *Identifier `json:"typeAnnotation,omitempty"`
	DefaultValue    Node        `json:"defaultValue,omitempty"`
	DeclarationKind string      `json:"declarationKind"`
	Name            *Identifier `json:"name"`
	AccessModifier  string      `json:"accessModifier,omitempty"`
	Readonly        bool        `json:"isReadonly,omitempty"`
}

type Field struct {
	Base
	Name            *Identifier `json:"name"`
	DeclarationKind string      `json:"declarationKind,omitempty"`
	TypeAnnotation  *Identifier `json:"typeAnnotation,omitempty"`
	Initializer     Node        `json:"initializer,omitempty"`
	AccessModifier  string      `json:"accessModifier,omitempty"`
	Readonly        bool        `json:"isReadonly,omitempty"`
	Static          bool        `json:"isStatic,omitempty"`
	Override        bool        `json:"override,omitempty"`
}

type Method struct {
	Base
	Name            *Identifier  `json:"name"`
	Parameters      []*Parameter `json:"parameters"`
	ReturnType      *Identifier  `json:"returnType,omitempty"`
	Body            *Block       `json:"body"`
	DeclarationKind string       `json:"declarationKind,omitempty"`
	Accessor        string       `json:"accessorKind,omitempty"`
	Async           bool         `json:"async,omitempty"`
	Sync            bool         `json:"sync,omitempty"`
	Generator       bool         `json:"generator,omitempty"`
	Computed        bool         `json:"computed,omitempty"`
	ComputedKey     Node         `json:"computedKey,omitempty"`
	Operator        string       `json:"operator,omitempty"`
	AccessModifier  string       `json:"accessModifier,omitempty"`
	Static          bool         `json:"isStatic,omitempty"`
	Override        bool         `json:"override,omitempty"`
}

type New struct {
	Base
	Callee        Node          `json:"callee"`
	Args          []Node        `json:"args"`
	TypeArguments []*Identifier `json:"typeArguments,omitempty"`
}

type modifiers struct {
	access   string
	readonly bool
	static   bool
	async    bool
	sync     bool
	override bool
}

func (p *parser) modifiers() modifiers {
	var result modifiers
	for p.peek().Kind == lexer.Identifier {
		switch p.value() {
		case "public", "private", "protected":
			result.access = p.value()
		case "readonly":
			result.readonly = true
		case "static":
			result.static = true
		case "override":
			next := p.tokens[min(p.index+1, len(p.tokens)-1)]
			if next.Kind != lexer.Identifier && !p.tokenAfterIs("[") && !p.tokenAfterIs("*") {
				return result
			}
			result.override = true
		case "async":
			result.async = true
		case "sync":
			next := p.tokens[min(p.index+1, len(p.tokens)-1)]
			if next.Kind != lexer.Identifier {
				return result
			}
			result.sync = true
		default:
			return result
		}
		p.advance()
	}
	return result
}

func (p *parser) classStatement(declared bool) *Class {
	start := p.position()
	comments := p.peek().LeadingComments
	p.expect("class")
	class := &Class{Name: p.identifier(), Members: make([]Node, 0), Comments: comments, Declared: declared}
	if p.take("<") {
		class.TypeParameters = p.typeParameters()
	}
	if p.take("(") {
		class.PrimaryParameters = p.primaryParameters()
	}
	if p.take("extends") || p.take(":") {
		class.ExtendsType = p.identifier()
		if p.take("(") {
			class.ExtendsArguments = p.elements(")", false)
		}
	}
	if p.take("implements") {
		for {
			class.ImplementsTypes = append(class.ImplementsTypes, p.typeAnnotation())
			if !p.take(",") {
				break
			}
		}
	}
	if p.take("{") {
		for !p.take("}") {
			if p.take(";") {
				continue
			}
			class.Members = append(class.Members, p.classMember(declared))
		}
	} else if class.PrimaryParameters == nil {
		p.fail("Expected class body")
	}
	class.Base = p.location(ClassStatement, start)
	return class
}

func (p *parser) declarationKind() string {
	if p.is("let") || p.is("var") || p.is("val") || p.is("const") {
		return p.advance().Value.String()
	}
	return ""
}

func (p *parser) primaryParameters() []*PrimaryParameter {
	parameters := make([]*PrimaryParameter, 0)
	for !p.take(")") {
		start := p.position()
		modifiers := p.modifiers()
		kind := p.declarationKind()
		if kind == "" {
			kind = "const"
		}
		name := p.identifier()
		annotation := p.annotation()
		var value Node
		if p.take("=") {
			value = p.expression(1)
		}
		parameters = append(parameters, &PrimaryParameter{p.location(ClassPrimaryConstructorParameter, start),
			annotation, value, kind, name, modifiers.access, modifiers.readonly})
		if !p.take(",") {
			p.expect(")")
			break
		}
	}
	return parameters
}

func (p *parser) classMember(declared bool) Node {
	start := p.position()
	modifiers := p.modifiers()
	kind := p.declarationKind()
	if p.is("func") || p.is("fun") || p.is("fn") || p.is("function") {
		kind = p.advance().Value.String()
	}
	generator := p.take("*")
	accessor := ""
	if next := p.tokens[min(p.index+1, len(p.tokens)-1)]; (p.is("get") || p.is("set")) &&
		(next.Kind == lexer.Identifier || next.Kind == lexer.Symbol && next.Value.String() == "[") {
		accessor = p.advance().Value.String()
	}
	var name *Identifier
	var key Node
	var operator string
	if p.is("[") {
		from := p.index
		keyStart := p.position()
		p.advance()
		key = p.expression(1)
		p.expect("]")
		label := ""
		for _, token := range p.tokens[from:p.index] {
			label += token.Value.String()
		}
		name = &Identifier{p.location(IdentifierKind, keyStart), label}
	} else {
		name, operator = p.overloadedName(p.identifier())
	}
	if p.is("(") || accessor != "" {
		parameters := p.parameters()
		returnType := p.returnAnnotation()
		var body *Block
		if declared && !p.is("{") {
			body = &Block{p.location(BlockStatement, p.position()), []Node{}}
		} else {
			body = p.callableBody()
		}
		method := &Method{p.location(ClassMethodMember, start), name, parameters, returnType, body,
			kind, accessor, modifiers.async, modifiers.sync, generator, key != nil, key, operator, modifiers.access, modifiers.static, modifiers.override}
		if declared {
			p.endStatement()
		}
		return method
	}
	annotation := p.annotation()
	if p.is("=>") {
		body := p.callableBody()
		return &Method{p.location(ClassMethodMember, start), name, []*Parameter{}, annotation, body,
			"", "get", false, false, false, false, nil, "", modifiers.access, modifiers.static, modifiers.override}
	}
	var value Node
	if p.take("=") {
		value = p.expression(1)
	}
	field := &Field{p.location(ClassFieldMember, start), name, kind, annotation, value, modifiers.access, modifiers.readonly || kind == "val", modifiers.static, modifiers.override}
	p.endStatement()
	return field
}

func (p *parser) newExpression(start lexer.Position) *New {
	var callee Node = p.identifier()
	for p.take(".") {
		property := p.identifier()
		callee = &Member{p.location(MemberExpression, callee.Location().Start), callee, property, false, false}
	}
	var typeArguments []*Identifier
	if p.take("<") {
		typeArguments = p.typeIdentifiers()
	}
	args := []Node{}
	if p.take("(") {
		args = p.elements(")", false)
	}
	return &New{p.location(NewExpression, start), callee, args, typeArguments}
}
