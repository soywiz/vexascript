package syntax

import (
	"sort"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type AnnotationStatement struct {
	Base
	Name       *Identifier  `json:"name"`
	Parameters []*Parameter `json:"parameters"`
}

type AnnotationApplication struct {
	Base
	Name          *Identifier   `json:"name"`
	Args          []Node        `json:"args"`
	TypeArguments []*Identifier `json:"typeArguments,omitempty"`
	Expression    Node          `json:"expression,omitempty"`
	Path          []*Identifier `json:"path,omitempty"`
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

func (p *parser) annotationStatement(start lexer.Position) *AnnotationStatement {
	node := &AnnotationStatement{Name: p.identifier(), Parameters: make([]*Parameter, 0)}
	if p.is("(") && p.tokenAfterIs("...") {
		node.Parameters = p.parameters()
	} else if p.take("(") {
		for _, parameter := range p.primaryParameters() {
			access := parameter.AccessModifier
			if access == "" {
				access = "public"
			}
			readOnly := parameter.Readonly || parameter.DeclarationKind == "val" || parameter.DeclarationKind == "const"
			node.Parameters = append(node.Parameters, &Parameter{
				Base: Base{Kind: FunctionParameter, Range: parameter.Range}, TypeAnnotation: parameter.TypeAnnotation,
				DefaultValue: parameter.DefaultValue, Name: parameter.Name, AccessModifier: access, Readonly: readOnly,
			})
		}
	}
	node.Base = p.location(AnnotationStatementKind, start)
	p.endStatement()
	return node
}

func (p *parser) annotatedStatement() Node {
	return p.annotated(p.statement)
}

func (p *parser) annotated(parse func() Node) Node {
	start := p.position()
	annotations := p.annotationApplications()
	node := parse()
	target := node
	if export, ok := node.(*Export); ok {
		target = export.Declaration
	}
	if expr, ok := target.(*Expression); ok {
		target = expr.Expression
	}
	if class, ok := target.(*Class); ok && !class.Declared && target != node {
		node.(interface{ Metadata() *Base }).Metadata().Range.Start = start
		if class.AnnotationMetadata != nil {
			annotations = append(annotations, class.Annotations...)
		}
		p.applyAnnotations(class, annotations, class.Range.Start)
		return node
	}
	return p.applyAnnotations(node, annotations, start)
}

func (p *parser) annotationApplications() []*AnnotationApplication {
	var annotations []*AnnotationApplication
	for p.take("@") {
		at := p.tokens.StartAt(p.index - 1)
		if p.is("(") {
			location := &Identifier{Base: p.location(IdentifierKind, at)}
			expression := p.primary()
			annotations = append(annotations, &AnnotationApplication{Base: p.location(AnnotationApplicationKind, at), Name: location, Args: []Node{}, Expression: expression})
			continue
		}
		name := p.identifier()
		var path []*Identifier
		for p.take(".") {
			path = append(path, p.identifier())
		}
		var typeArguments []*Identifier
		if p.is("<") {
			typeArguments = p.typeArgumentsFollowedBy("(")
		}
		args := make([]Node, 0)
		if p.take("(") {
			args = p.callArguments()
		}
		annotations = append(annotations, &AnnotationApplication{Base: p.location(AnnotationApplicationKind, at), Name: name, Args: args, Path: path, TypeArguments: typeArguments})
	}
	return annotations
}

func FindAnnotation(node Node, name string) *AnnotationApplication {
	carrier, ok := node.(interface{ Metadata() *Base })
	if !ok || carrier.Metadata().AnnotationMetadata == nil {
		return nil
	}
	for _, annotation := range carrier.Metadata().Annotations {
		if len(annotation.Path) == 0 && annotation.Name.Name == name {
			return annotation
		}
	}
	return nil
}

func (p *parser) invalidAnnotation(message string, node Node, fallback *AnnotationApplication) {
	if node == nil {
		node = fallback.Name
	}
	start := node.Location().Start.Offset
	index := sort.Search(p.tokens.Len(), func(index int) bool {
		return p.tokens.StartAt(index).Offset >= start
	})
	panic(&Error{Message: message, Token: p.tokens.At(index)})
}

func isAnnotationLiteral(node Node, kind Kind) bool {
	literal, ok := node.(*Literal)
	return ok && literal.Kind == kind
}

func (p *parser) applyAnnotations(node Node, annotations []*AnnotationApplication, start lexer.Position) Node {
	if plain, ok := node.(Base); ok {
		node = &plain
	}
	metadata := node.(interface{ Metadata() *Base }).Metadata()
	metadata.Range.Start = start
	metadata.AnnotationMetadata = &AnnotationMetadata{Annotations: annotations}
	for _, annotation := range annotations {
		if len(annotation.Path) > 0 {
			continue
		}
		switch name := annotation.Name.Name; name {
		case "FFILibrary", "FFIStruct", "FFIAlign":
			if name == "FFIAlign" {
				if _, field := node.(*Field); field {
					continue
				}
			}
			p.applyForeignClassAnnotation(node, annotation)
		case "FFIName":
			if _, field := node.(*Field); field {
				p.invalidAnnotation("'@FFIName' can only be applied to a class method", annotation.Name, annotation)
			}
			if _, method := node.(*Method); method && (len(annotation.Args) != 1 || !isAnnotationLiteral(annotation.Args[0], StringLiteral)) {
				var first Node
				if len(annotation.Args) > 0 {
					first = annotation.Args[0]
				}
				p.invalidAnnotation("Expected a single string argument in '@FFIName'", first, annotation)
			}
		case "JsName", "JsInline":
			var text *string
			if len(annotation.Args) == 1 {
				if argument, ok := annotation.Args[0].(*Literal); ok && argument.Kind == StringLiteral {
					value := argument.Value.(lexer.Text).String()
					text = &value
				}
			}
			if text == nil {
				p.fail("Expected a single string argument in '@" + name + "'")
			}
			if name == "JsName" {
				metadata.JSName = text
				continue
			}
			function, ok := node.(*Function)
			if !ok {
				p.fail("'@JsInline' can only be applied to a function declaration")
			}
			function.JSInline = text
		}
	}
	return node
}

func (p *parser) applyForeignClassAnnotation(node Node, annotation *AnnotationApplication) {
	target := node
	if exported, ok := target.(*Export); ok && exported.Declaration != nil {
		target = exported.Declaration
	}
	class, ok := target.(*Class)
	name := annotation.Name.Name
	if !ok {
		p.invalidAnnotation("'@"+name+"' can only be applied to a class declaration", annotation.Name, annotation)
	}
	if name == "FFILibrary" {
		if len(annotation.Args) == 0 {
			p.invalidAnnotation("Expected one or more string arguments in '@FFILibrary'", nil, annotation)
		}
		for _, argument := range annotation.Args {
			if !isAnnotationLiteral(argument, StringLiteral) {
				p.invalidAnnotation("Expected one or more string arguments in '@FFILibrary'", annotation.Args[0], annotation)
			}
		}
	} else {
		p.validateForeignInteger(annotation)
	}
	if target != node {
		if class.AnnotationMetadata == nil {
			class.AnnotationMetadata = &AnnotationMetadata{}
		}
		class.Annotations = append(class.Annotations, annotation)
	}
}

func (p *parser) validateForeignInteger(annotation *AnnotationApplication) {
	if len(annotation.Args) == 1 && isAnnotationLiteral(annotation.Args[0], IntLiteral) {
		return
	}
	var first Node
	if len(annotation.Args) > 0 {
		first = annotation.Args[0]
	}
	p.invalidAnnotation("Expected a single integer argument in '@"+annotation.Name.Name+"'", first, annotation)
}
