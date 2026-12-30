package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type callNavigation struct {
	location      Location
	label         string
	documentation string
	span          Range
}

func (navigation callNavigation) hover() *Hover {
	return markdownHover(navigation.label, navigation.documentation, navigation.span)
}

func (w Workspace) namedArgumentNavigation(doc *Document, pos Position) *callNavigation {
	if doc.Program == nil {
		return nil
	}
	var name *syntax.Identifier
	var callee syntax.Node
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if name != nil || !LSPRange(node).contains(pos) {
			return false
		}
		var arguments []syntax.Node
		var invoked syntax.Node
		switch node := node.(type) {
		case *syntax.Call:
			arguments, invoked = node.Args, node.Callee
		case *syntax.New:
			arguments, invoked = node.Args, node.Callee
		}
		for _, argument := range arguments {
			if named, ok := argument.(*syntax.NamedArgument); ok && LSPRange(named.Name).contains(pos) {
				name, callee = named.Name, invoked
				return false
			}
		}
		return true
	}, nil)
	if name == nil {
		return nil
	}
	if member, ok := callee.(*syntax.Member); ok && !member.Computed {
		callee = member.Property
	}
	target := w.SymbolDefinition(doc, LSPRange(callee).Start)
	if target == nil {
		return nil
	}
	owner := doc
	if target.URI != doc.URI {
		path, ok := FilePath(target.URI)
		if !ok {
			return nil
		}
		owner = w.document(path)
	}
	if owner == nil || owner.Program == nil {
		return nil
	}
	return owner.parameterAtDefinition(*target, name)
}

func (d *Document) parameterAtDefinition(definition Location, argument *syntax.Identifier) *callNavigation {
	var result *callNavigation
	setParameter := func(node syntax.Node, name, annotation *syntax.Identifier) {
		if name.Name != argument.Name {
			return
		}
		typeName := "unknown"
		if annotation != nil {
			typeName = annotation.Name
		}
		first, _, _ := d.Program.BoundaryTokens(node.Location())
		result = &callNavigation{
			location:      Location{d.URI, LSPRange(name)},
			label:         "parameter " + name.Name + ": " + typeName,
			documentation: readDocumentation(first.Comments()),
			span:          LSPRange(argument),
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(definition.Range.Start) {
			return false
		}
		var name *syntax.Identifier
		var parameters []*syntax.Parameter
		switch node := node.(type) {
		case *syntax.Function:
			name, parameters = node.Name, node.Parameters
		case *syntax.Method:
			name, parameters = node.Name, node.Parameters
		case *syntax.InterfaceMethod:
			name, parameters = node.Name, node.Parameters
		case *syntax.AnnotationStatement:
			name, parameters = node.Name, node.Parameters
		case *syntax.Class:
			if LSPRange(node.Name).contains(definition.Range.Start) {
				name = node.Name
				constructor := classConstructor(node)
				if constructor != nil {
					parameters = constructor.Parameters
				} else {
					for _, parameter := range node.PrimaryParameters {
						setParameter(parameter, parameter.Name, parameter.TypeAnnotation)
					}
				}
			}
		}
		if name != nil && LSPRange(name).contains(definition.Range.Start) {
			for _, parameter := range parameters {
				if name, ok := parameter.Name.(*syntax.Identifier); ok {
					setParameter(parameter, name, parameter.TypeAnnotation)
				}
			}
		}
		return result == nil
	}, nil)
	return result
}

func classConstructor(class *syntax.Class) *syntax.Method {
	for _, node := range class.Members {
		if method, ok := node.(*syntax.Method); ok && method.Name.Name == "constructor" {
			return method
		}
	}
	return nil
}

func (w Workspace) baseConstructorNavigation(doc *Document, pos Position) *callNavigation {
	if doc.Program == nil {
		return nil
	}
	var selected *syntax.Class
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if selected != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if class, ok := node.(*syntax.Class); ok && class.ExtendsType != nil && class.ExtendsArguments != nil &&
			LSPRange(class.ExtendsType).contains(pos) {
			selected = class
		}
		return selected == nil
	}, nil)
	if selected == nil {
		return nil
	}
	hierarchy := newMethodHierarchy(w, doc)
	owner := hierarchy.resolveType(hierarchy.path, selected.BaseName(), false)
	if owner == nil {
		return nil
	}
	declaring := hierarchy.document(owner.path)
	if declaring == nil {
		return nil
	}
	class := declaring.classDeclarations()[owner.name]
	if class == nil {
		return nil
	}
	name, comments := class.Name, class.Comments
	if constructor := classConstructor(class); constructor != nil {
		name, comments = constructor.Name, constructor.Comments
	}
	return &callNavigation{
		location:      Location{declaring.URI, LSPRange(name)},
		label:         selected.ExtendsType.Name + "(" + strings.Join(doc.Analysis.ConstructorParameterLabels(selected.ExtendsType, class), ", ") + "): " + class.Name.Name,
		documentation: readDocumentation(comments),
		span:          LSPRange(selected.ExtendsType),
	}
}
