package syntax

import (
	"bytes"
	"encoding/json"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type Class struct {
	Base
	Name                 *Identifier         `json:"name,omitempty"`
	Members              []Node              `json:"members"`
	Declared             bool                `json:"declared,omitempty"`
	Abstract             bool                `json:"abstract,omitempty"`
	TypeParameters       []*TypeParameter    `json:"typeParameters,omitempty"`
	ExtendsType          *Identifier         `json:"extendsType,omitempty"`
	ImplementsTypes      []*Identifier       `json:"implementsTypes,omitempty"`
	ExtraExtendsTypes    []*Identifier       `json:"extraExtendsTypes,omitempty"`
	ExtraImplementsTypes []*Identifier       `json:"extraImplementsTypes,omitempty"`
	Delegates            []*ClassDelegate    `json:"classDelegates,omitempty"`
	PrimaryParameters    []*PrimaryParameter `json:"primaryConstructorParameters,omitempty"`
	InitBlocks           []*ClassInitBlock   `json:"initBlocks,omitempty"`
	ExtendsArgumentsEnd  lexer.Position      `json:"-"`
	ExtendsArguments     []Node              `json:"extendsArguments,omitempty"`
	Comments             []lexer.Comment     `json:"-"`
	TypeScript           bool                `json:"-"`
}

type ClassInitBlock struct {
	Base
	Body *Block `json:"body"`
}

type ClassDelegate struct {
	Base
	TypeAnnotation *Identifier `json:"typeAnnotation"`
	Expression     Node        `json:"expression"`
}

func (c *Class) BaseName() string {
	if c.ExtendsType == nil {
		return ""
	}
	name, _, _ := strings.Cut(c.ExtendsType.Name, "<")
	return name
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
	AutoAccessor       bool        `json:"autoAccessor,omitempty"`
	ComputedKey        Node        `json:"computedKey,omitempty"`
	Computed           bool        `json:"-"`
	Name               *Identifier `json:"name"`
	DeclarationKind    string      `json:"declarationKind,omitempty"`
	Override           bool        `json:"override,omitempty"`
	Optional           bool        `json:"optional,omitempty"`
	DefiniteAssignment bool        `json:"definiteAssignment,omitempty"`
	Unchecked          bool        `json:"uncheckedInitialization,omitempty"`
	TypeAnnotation     *Identifier `json:"typeAnnotation,omitempty"`
	Initializer        Node        `json:"initializer,omitempty"`
	AccessModifier     string      `json:"accessModifier,omitempty"`
	Readonly           bool        `json:"isReadonly,omitempty"`
	Static             bool        `json:"isStatic,omitempty"`
	Abstract           bool        `json:"abstract,omitempty"`
	Declared           bool        `json:"declared,omitempty"`
}

type Method struct {
	Base
	Comments        []lexer.Comment  `json:"-"`
	Name            *Identifier      `json:"name"`
	Parameters      []*Parameter     `json:"parameters"`
	ReturnType      *Identifier      `json:"returnType,omitempty"`
	TypeParameters  []*TypeParameter `json:"typeParameters,omitempty"`
	Optional        bool             `json:"optional,omitempty"`
	MissingBody     bool             `json:"missingBody,omitempty"`
	Body            *Block           `json:"body"`
	DeclarationKind string           `json:"declarationKind,omitempty"`
	Accessor        string           `json:"accessorKind,omitempty"`
	Async           bool             `json:"async,omitempty"`
	Sync            bool             `json:"sync,omitempty"`
	Generator       bool             `json:"generator,omitempty"`
	Computed        bool             `json:"computed,omitempty"`
	ComputedKey     Node             `json:"computedKey,omitempty"`
	Operator        string           `json:"operator,omitempty"`
	Override        bool             `json:"override,omitempty"`
	AccessModifier  string           `json:"accessModifier,omitempty"`
	Readonly        bool             `json:"isReadonly,omitempty"`
	Static          bool             `json:"isStatic,omitempty"`
	Abstract        bool             `json:"abstract,omitempty"`
}

func encodeClassMember(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(value)
	return buffer.Bytes(), err
}

func (parameter *PrimaryParameter) MarshalJSON() ([]byte, error) {
	type parameterJSON PrimaryParameter
	if parameter.AnnotationMetadata == nil {
		return encodeClassMember((*parameterJSON)(parameter))
	}
	return encodeClassMember(struct {
		*parameterJSON
		Annotations []*AnnotationApplication `json:"annotations,omitempty"`
	}{(*parameterJSON)(parameter), parameter.Annotations})
}

func (field *Field) MarshalJSON() ([]byte, error) {
	type fieldJSON Field
	if field.AnnotationMetadata == nil {
		return encodeClassMember((*fieldJSON)(field))
	}
	return encodeClassMember(struct {
		*fieldJSON
		Annotations []*AnnotationApplication `json:"annotations,omitempty"`
		Unchecked   bool                     `json:"uncheckedInitialization,omitempty"`
	}{(*fieldJSON)(field), field.Annotations, field.Unchecked})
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

func (method *Method) MarshalJSON() ([]byte, error) {
	type methodJSON Method
	if method.AnnotationMetadata == nil {
		return encodeClassMember((*methodJSON)(method))
	}
	return encodeClassMember(struct {
		*methodJSON
		Annotations []*AnnotationApplication `json:"annotations,omitempty"`
	}{(*methodJSON)(method), method.Annotations})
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
	abstract bool
	declared bool
}

func (p *parser) modifiers() modifiers {
	var result modifiers
	for p.tokens.KindAt(p.index) == lexer.Identifier {
		next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
		if next.Kind != lexer.Identifier && !p.tokenAfterIs("[") && !p.tokenAfterIs("*") && !p.tokenAfterIs("#") {
			return result
		}
		switch p.value() {
		case "public", "private", "protected":
			result.access = p.value()
		case "readonly":
			result.readonly = true
		case "static":
			result.static = true
		case "abstract", "declare":
			if p.is("abstract") {
				result.abstract = true
			} else {
				result.declared = true
			}
		case "override":
			result.override = true
		case "async":
			result.async = true
		case "sync":
			result.sync = true
		default:
			return result
		}
		p.advance()
	}
	return result
}

func (p *parser) baseConstructorArguments(class *Class) {
	class.ExtendsArguments = p.callArguments()
	class.ExtendsArgumentsEnd = p.previousEnd()
}

func (p *parser) classStatement(declared bool) *Class {
	return p.classLike(declared, ClassStatement)
}

func (p *parser) classLike(declared bool, kind Kind) *Class {
	start := p.position()
	comments := p.peek().Comments()
	abstract := p.take("abstract")
	p.expect("class")
	var name *Identifier
	if kind == ClassStatement || (p.peek().Kind == lexer.Identifier && !p.is("extends") && !p.is("implements")) {
		name = p.identifier()
	}
	class := &Class{Name: name, Members: make([]Node, 0), Comments: comments, Declared: declared, Abstract: abstract, TypeScript: p.typeScript}
	if p.take("<") {
		class.TypeParameters = p.typeParameters()
	}
	if p.take("(") {
		class.PrimaryParameters = p.primaryParameters()
	}
	if p.take(":") {
		class.ExtendsType = p.typeAnnotation()
		if p.take("(") {
			p.baseConstructorArguments(class)
		}
		p.classDelegate(class, class.ExtendsType)
		for p.take(",") {
			typ := p.typeAnnotation()
			class.ImplementsTypes = append(class.ImplementsTypes, typ)
			p.classDelegate(class, typ)
		}
	}
	for p.is("extends") || p.is("implements") {
		if p.take("extends") {
			parent := p.heritageType()
			if class.ExtendsType != nil {
				class.ExtraExtendsTypes = append(class.ExtraExtendsTypes, parent)
				continue
			}
			class.ExtendsType = parent
			if p.take("(") {
				p.baseConstructorArguments(class)
			}
			continue
		}
		p.expect("implements")
		var types []*Identifier
		for {
			typ := p.heritageType()
			types = append(types, typ)
			p.classDelegate(class, typ)
			if !p.take(",") {
				break
			}
		}
		if len(class.ImplementsTypes) == 0 {
			class.ImplementsTypes = types
		} else {
			class.ExtraImplementsTypes = append(class.ExtraImplementsTypes, types...)
		}
	}
	if p.take("{") {
		for !p.take("}") {
			if p.take(";") {
				continue
			}
			if !p.typeScript && p.is("init") && p.tokenAfterIs("{") {
				start := p.advance().Range.Start
				body := p.block()
				class.InitBlocks = append(class.InitBlocks, &ClassInitBlock{p.location(ClassInitBlockKind, start), body})
				p.endStatement()
				continue
			}
			class.Members = append(class.Members, p.classMembers(declared)...)
		}
	} else if p.typeScript && class.PrimaryParameters == nil {
		p.fail("Expected class body")
	}
	class.Base = p.location(kind, start)
	return class
}

func (p *parser) heritageType() *Identifier {
	start := p.position()
	text := p.typeTextWithOptions(false, true)
	return &Identifier{p.location(IdentifierKind, start), text}
}

func (p *parser) classDelegate(class *Class, annotation *Identifier) {
	if !p.take("by") {
		return
	}
	start := p.position()
	var expression Node
	if p.take("{") {
		expression = p.object(start)
	} else {
		p.suppressTrailingLambda++
		expression = p.expression(1)
		p.suppressTrailingLambda--
	}
	class.Delegates = append(class.Delegates, &ClassDelegate{
		Base: p.location(ClassDelegateKind, annotation.Range.Start), TypeAnnotation: annotation, Expression: expression,
	})
}

func (p *parser) declarationKind() string {
	if !p.startsVariable() {
		return ""
	}
	next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
	if next.Kind == lexer.Identifier || p.tokenAfterIs("[") || p.tokenAfterIs("{") ||
		p.is("var") && p.tokenAfterIs("!") && p.tokens.KindAt(min(p.index+2, p.tokens.Len()-1)) == lexer.Identifier {
		return p.advance().Value.String()
	}
	return ""
}

func (p *parser) primaryParameters() []*PrimaryParameter {
	parameters := make([]*PrimaryParameter, 0)
	for !p.take(")") {
		annotations := p.annotationApplications()
		for _, annotation := range annotations {
			switch annotation.Name.Name {
			case "FFISize", "FFIOffset", "FFIAlign":
				p.validateForeignInteger(annotation)
			}
		}
		start := p.position()
		modifiers := p.modifiers()
		// In a primary parameter, "val" is a modifier only before a name.
		kind := "const"
		if p.lookahead(1).Kind == lexer.Identifier && (p.is("val") || p.canStartVariable(p.value())) {
			kind = p.advance().Value.String()
		}
		name := p.identifier()
		annotation := p.annotation()
		var value Node
		if p.take("=") {
			value = p.expression(1)
		}
		base := p.location(ClassPrimaryConstructorParameter, start)
		if len(annotations) > 0 {
			base.AnnotationMetadata = &AnnotationMetadata{Annotations: annotations}
		}
		parameters = append(parameters, &PrimaryParameter{base,
			annotation, value, kind, name, modifiers.access, modifiers.readonly})
		if !p.take(",") {
			p.expect(")")
			break
		}
	}
	return parameters
}

func (p *parser) classMembers(declared bool) []Node {
	if p.is("@") {
		annotationStart := p.position()
		annotations := p.annotationApplications()
		members := p.classMembers(declared)
		for index, member := range members {
			start := member.Location().Start
			if index == 0 {
				start = annotationStart
			}
			members[index] = p.applyAnnotations(member, annotations, start)
		}
		return members
	}
	comments := p.peek().Comments()
	start := p.position()
	modifiers := p.modifiers()
	kind := p.declarationKind()
	unchecked := !p.typeScript && kind == "var" && p.take("!")
	if next := p.tokens.At(min(p.index+1, p.tokens.Len()-1)); next.Kind == lexer.Identifier &&
		(p.is("func") || p.is("fun") || p.is("fn") || p.is("function")) {
		kind = p.advance().Value.String()
	}
	generator := p.take("*")
	accessor := ""
	autoAccessor := false
	if next := p.tokens.At(min(p.index+1, p.tokens.Len()-1)); (p.is("get") || p.is("set") || p.is("accessor")) &&
		(next.Kind == lexer.Identifier || p.tokenAfterIs("[") || p.tokenAfterIs("#")) {
		autoAccessor = p.take("accessor")
		if !autoAccessor {
			accessor = p.advance().Value.String()
		}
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
		for index := from; index < p.index; index++ {
			token := p.tokens.At(index)
			label += token.Value.String()
		}
		name = &Identifier{p.location(IdentifierKind, keyStart), label}
	} else if p.is("#") {
		name = p.memberIdentifier()
	} else {
		name, operator = p.overloadedName(p.propertyName())
	}
	optional := p.take("?")
	var typeParameters []*TypeParameter
	if p.take("<") {
		typeParameters = p.typeParameters()
	}
	if p.is("(") || accessor != "" {
		parameters := p.parameters()
		returnType := p.returnAnnotation()
		var body *Block
		signatureOnly := !p.is("{") && !p.is("=>")
		if signatureOnly {
			body = &Block{p.location(BlockStatement, name.Range.Start), []Node{}}
		} else {
			body = p.callableBody()
		}
		method := &Method{
			Base: p.location(ClassMethodMember, start), Name: name, Parameters: parameters, ReturnType: returnType,
			TypeParameters: typeParameters, Optional: optional, MissingBody: signatureOnly && !declared && !modifiers.abstract,
			Body: body, DeclarationKind: kind, Accessor: accessor, Async: modifiers.async,
			Sync: modifiers.sync, Generator: generator, Computed: key != nil, ComputedKey: key, Operator: operator,
			Override: modifiers.override, AccessModifier: modifiers.access, Readonly: modifiers.readonly,
			Static: modifiers.static, Abstract: modifiers.abstract, Comments: comments,
		}
		if signatureOnly || declared || modifiers.abstract {
			p.endStatement()
		}
		return []Node{method}
	}
	definite := !optional && p.take("!")
	annotation := p.annotation()
	if p.is("=>") {
		body := p.callableBody()
		return []Node{&Method{
			Base: p.location(ClassMethodMember, start), Name: name, Parameters: []*Parameter{}, ReturnType: annotation,
			Body: body, Accessor: "get", Override: modifiers.override, AccessModifier: modifiers.access,
			Static: modifiers.static, Abstract: modifiers.abstract,
		}}
	}
	if p.is("{") {
		accessors := p.propertyAccessors(name, annotation, "accessor block")
		getters := make([]Node, 0, len(accessors))
		setters := make([]Node, 0, len(accessors))
		for _, method := range accessors {
			method.Override, method.AccessModifier = modifiers.override, modifiers.access
			method.Readonly, method.Static, method.Abstract = modifiers.readonly, modifiers.static, modifiers.abstract
			if method.Accessor == "get" {
				getters = append(getters, method)
			} else {
				setters = append(setters, method)
			}
		}
		return append(getters, setters...)
	}
	var value Node
	if p.take("=") {
		value = p.expression(1)
	}
	field := &Field{
		AutoAccessor: autoAccessor,
		Base:         p.location(ClassFieldMember, start), Name: name, DeclarationKind: kind, Computed: key != nil, ComputedKey: key,
		Override: modifiers.override, Optional: optional, DefiniteAssignment: definite, Unchecked: unchecked,
		TypeAnnotation: annotation, Initializer: value, AccessModifier: modifiers.access,
		Readonly: modifiers.readonly || kind == "val", Static: modifiers.static,
		Abstract: modifiers.abstract, Declared: modifiers.declared,
	}
	p.endStatement()
	return []Node{field}
}

func (p *parser) newExpression(start lexer.Position) *New {
	var callee Node
	if p.is("(") {
		callee = p.primary()
	} else {
		callee = p.identifier()
	}
	for p.take(".") {
		property := p.memberIdentifier()
		callee = &Member{Base: p.location(MemberExpression, callee.Location().Start), Object: callee, Property: property}
	}
	var typeArguments []*Identifier
	if p.take("<") {
		typeArguments = p.typeIdentifiers()
	}
	args := []Node{}
	if p.take("(") {
		args = p.callArguments()
	}
	return &New{p.location(NewExpression, start), callee, args, typeArguments}
}
