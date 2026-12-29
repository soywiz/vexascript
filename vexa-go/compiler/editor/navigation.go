package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Markup struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type Hover struct {
	Contents Markup `json:"contents"`
	Range    Range  `json:"range"`
}

func (d *Document) Hover(p Position) *Hover {
	if parameter, location := d.documentationParameterAt(p); parameter != nil {
		if binding := d.Analysis.Bindings[parameter]; binding != nil {
			valueType := binding.Type
			if declaration, ok := binding.Declaration.(*syntax.Parameter); ok && declaration.TypeAnnotation != nil {
				valueType = declaration.TypeAnnotation.Name
			}
			return markdownHover("parameter "+parameter.Name+": "+valueType, "", location)
		}
	}
	if property, location := d.intrinsicJSXTagAt(p); property.Declaration != nil {
		kind := "let "
		if property.Intrinsic {
			kind = "class "
		}
		return markdownHover(kind+property.Name+": "+property.Type, "", location)
	}
	if property, location := d.jsxAttributeAt(p); property.Declaration != nil {
		if property.Intrinsic {
			return markdownHover("let "+property.Name+": "+property.Type, "", location)
		}
		return markdownHover("parameter "+property.Name+": "+property.Type, "", location)
	}
	if hover, _ := d.contextualObjectProperty(p); hover != nil {
		return hover
	}
	if declaration, name := d.annotationAt(p); declaration != nil {
		return markdownHover(annotationLabel(declaration), "", LSPRange(name))
	}
	binding, id := d.bindingAt(p)
	if target := d.typeSymbolAt(p, binding); target != nil {
		if alias, ok := target.declaration.(*syntax.TypeAlias); ok {
			parameters := make([]string, len(alias.TypeParameters))
			for i, parameter := range alias.TypeParameters {
				parameters[i] = parameter.Name.Name
			}
			label := "type " + target.name
			if len(parameters) > 0 {
				label += "<" + strings.Join(parameters, ", ") + ">"
			}
			if text := d.Analysis.TypeAliasHoverText(target.name, target.offset); text != "" {
				return markdownHover(label+" = "+text, "", target.span)
			}
		}
	}
	if binding == nil {
		if target := d.operatorAt(p); target != nil {
			return d.operatorHover(target)
		}
		return d.expressionHover(p)
	}
	if binding.ImplicitReceiver() {
		if _, extension := binding.Declaration.(*syntax.Function); extension {
			return invocationHover("method ", d.Analysis.ReceiverInvocation(id), LSPRange(id))
		}
		if _, property := binding.Declaration.(*syntax.Variable); property {
			return markdownHover("const "+id.Name+": "+binding.Type, "", LSPRange(id))
		}
	}
	if current, ok := FilePath(d.URI); ok && binding.Kind == "field" {
		if source := binding.SourcePath(); source != "" && source != current {
			return d.expressionHover(p)
		}
	}
	if imported, ok := binding.Declaration.(*syntax.Import); ok {
		if signatures := d.Analysis.ImportedFunctionSignatures(id); len(signatures) > 0 {
			selected := signatures[0]
			label := "function " + binding.Name.Name + ": (" + strings.Join(selected.Parameters, ", ") + ") => " + selected.ReturnType
			return markdownHover(label, readDocumentation(selected.Comments), LSPRange(id))
		}
		if binding.Type == "any" && modulegraph.IsNodeBuiltin(imported.Path()) {
			return markdownHover("const "+binding.Name.Name+": any", "", LSPRange(id))
		}
	}
	kind := binding.Kind
	switch kind {
	case "val":
		kind = "const"
	case "var":
		kind = "let"
	}
	valueType := binding.Type
	if inferred := d.Analysis.Types[id]; inferred != "" && inferred != "any" {
		valueType = inferred
	}
	name := binding.Name.Name
	if kind != "field" || id == binding.Name {
		name = kind + " " + name
	}
	text := name + ": " + valueType
	documentation := ""
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		text = "function " + node.Name.Name + ": (" + strings.Join(d.parameterLabels(node.Parameters), ", ") + ") => " + binding.Type
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		text = d.methodHoverLabel(node, binding.Type)
		if node.Accessor != "get" {
			text = "method " + text
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.PrimaryParameter:
		text = binding.Name.Name + ": " + valueType
	case *syntax.Class:
		documentation = readDocumentation(node.Comments)
	}
	return markdownHover(text, documentation, LSPRange(id))
}

func markdownHover(text, documentation string, location Range) *Hover {
	markdown := "```typescript\n" + text + "\n```"
	if documentation != "" {
		markdown += "\n\n" + documentation
	}
	return &Hover{Markup{"markdown", markdown}, location}
}

func (d *Document) methodHoverLabel(method *syntax.Method, valueType string) string {
	if method.Accessor == "get" {
		return method.Name.Name + ": " + valueType
	}
	return method.Name.Name + ": (" + strings.Join(d.signatureParameterLabels(method.Parameters), ", ") + ") => " + valueType
}

func (d *Document) expressionHover(p Position) *Hover {
	if d.Analysis == nil {
		return nil
	}
	var result *Hover
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		return LSPRange(node).contains(p)
	}, func(node syntax.Node) {
		name := d.Analysis.Types[node]
		location := LSPRange(node)
		if name != "" && (result == nil || rangeSize(location) < rangeSize(result.Range)) {
			result = markdownHover("expression: "+name, "", location)
		}
	})
	return result
}

func (d *Document) parameterLabels(parameters []*syntax.Parameter) []string {
	labels := make([]string, len(parameters))
	for i, parameter := range parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok {
			valueType := "any"
			if binding := d.Analysis.Bindings[name]; binding != nil {
				valueType = binding.Type
			} else if parameter.TypeAnnotation != nil {
				valueType = parameter.TypeAnnotation.Name
			}
			labels[i] = name.Name + ": " + valueType
		} else {
			span := LSPRange(parameter.Name)
			label := d.Source[byteOffset(d.Source, span.Start):byteOffset(d.Source, span.End)]
			labels[i] = label + ": any"
		}
	}
	return labels
}
