package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func declaredAnnotations(program *syntax.Program) []*syntax.AnnotationStatement {
	var declarations []*syntax.AnnotationStatement
	if program == nil {
		return declarations
	}
	for _, statement := range program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if annotation, ok := statement.(*syntax.AnnotationStatement); ok {
			declarations = append(declarations, annotation)
		}
	}
	return declarations
}

func (d *Document) annotationApplicationAt(position Position) *syntax.AnnotationApplication {
	var selected *syntax.AnnotationApplication
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !LSPRange(node).contains(position) {
			return false
		}
		if annotated, ok := node.(interface{ Metadata() *syntax.Base }); ok {
			if metadata := annotated.Metadata().AnnotationMetadata; metadata != nil {
				for _, annotation := range metadata.Annotations {
					location := LSPRange(annotation)
					if location.contains(position) && (selected == nil || rangeSize(location) <= rangeSize(LSPRange(selected))) {
						selected = annotation
					}
				}
			}
		}
		return true
	}, nil)
	return selected
}

func (d *Document) annotationDeclaration(name string) *syntax.AnnotationStatement {
	for _, program := range []*syntax.Program{d.Program, runtimeAnnotations()} {
		for _, declaration := range declaredAnnotations(program) {
			if declaration.Name.Name == name {
				return declaration
			}
		}
	}
	return nil
}

func (d *Document) annotationAt(position Position) (*syntax.AnnotationStatement, *syntax.Identifier) {
	if application := d.annotationApplicationAt(position); application != nil && LSPRange(application.Name).contains(position) {
		return d.annotationDeclaration(application.Name.Name), application.Name
	}
	return nil, nil
}

func (d *Document) annotationDefinition(position Position) *Location {
	if declaration, _ := d.localAnnotationAt(position); declaration != nil {
		return &Location{d.URI, LSPRange(declaration.Name)}
	}
	if declaration, _ := d.annotationAt(position); declaration != nil {
		return runtimeLocation(analysis.RuntimeDeclarationLocation{
			FileName: "vexascript.d.vx", Range: declaration.Name.Range,
		})
	}
	return nil
}

func (d *Document) localAnnotationAt(position Position) (*syntax.AnnotationStatement, *syntax.Identifier) {
	application := d.annotationApplicationAt(position)
	for _, declaration := range declaredAnnotations(d.Program) {
		if LSPRange(declaration.Name).contains(position) {
			return declaration, declaration.Name
		}
		if application != nil && application.Name.Name == declaration.Name.Name && LSPRange(application.Name).contains(position) {
			return declaration, application.Name
		}
	}
	return nil, nil
}

func (d *Document) annotationReferences(declaration *syntax.AnnotationStatement, includeDeclaration bool) []Location {
	references := make([]Location, 0)
	if includeDeclaration {
		references = append(references, Location{d.URI, LSPRange(declaration.Name)})
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if annotated, ok := node.(interface{ Metadata() *syntax.Base }); ok {
			if metadata := annotated.Metadata().AnnotationMetadata; metadata != nil {
				for _, application := range metadata.Annotations {
					if application.Name.Name == declaration.Name.Name {
						references = append(references, Location{d.URI, LSPRange(application.Name)})
					}
				}
			}
		}
		return true
	}, nil)
	return references
}

func annotationParameterLabels(annotation *syntax.AnnotationStatement) []string {
	parameters := make([]string, len(annotation.Parameters))
	for i, parameter := range annotation.Parameters {
		name, valueType := "unknown", "unknown"
		if names := syntax.BindingIdentifiers(parameter.Name); len(names) != 0 {
			name = names[0].Name
		}
		if parameter.TypeAnnotation != nil {
			valueType = parameter.TypeAnnotation.Name
		}
		if parameter.AccessModifier == "public" {
			if parameter.Readonly {
				name = "const " + name
			} else {
				name = "var " + name
			}
		}
		parameters[i] = name + ": " + valueType
	}
	return parameters
}

func annotationLabel(annotation *syntax.AnnotationStatement) string {
	return "annotation " + annotation.Name.Name + "(" + strings.Join(annotationParameterLabels(annotation), ", ") + ")"
}
