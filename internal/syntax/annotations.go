package syntax

import (
	"sort"

	"github.com/soywiz/vexascript/internal/lexer"
)

type AnnotationStatement struct {
	Base
	Name       *Identifier  `json:"name"`
	Parameters []*Parameter `json:"parameters"`
}

type AnnotationApplication struct {
	Base
	Name *Identifier `json:"name"`
	Args []Node      `json:"args"`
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
	return p.applyAnnotations(parse(), annotations, start)
}

func (p *parser) annotationApplications() []*AnnotationApplication {
	var annotations []*AnnotationApplication
	for p.take("@") {
		at := p.tokens[p.index-1].Range.Start
		name := p.identifier()
		args := make([]Node, 0)
		if p.take("(") {
			args = p.callArguments()
		}
		annotations = append(annotations, &AnnotationApplication{Base: p.location(AnnotationApplicationKind, at), Name: name, Args: args})
	}
	return annotations
}

func FindAnnotation(node Node, name string) *AnnotationApplication {
	carrier, ok := node.(interface{ Metadata() *Base })
	if !ok || carrier.Metadata().AnnotationMetadata == nil {
		return nil
	}
	for _, annotation := range carrier.Metadata().Annotations {
		if annotation.Name.Name == name {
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
	index := sort.Search(len(p.tokens), func(index int) bool {
		return p.tokens[index].Range.Start.Offset >= start
	})
	panic(&Error{Message: message, Token: p.tokens[index]})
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
