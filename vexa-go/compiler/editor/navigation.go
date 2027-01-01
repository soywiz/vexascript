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
	return Workspace{}.localHover(d, p)
}

func (w Workspace) localHover(d *Document, p Position) *Hover {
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
	if declaration, name := d.annotationReferenceAt(p); declaration != nil {
		return markdownHover(annotationLabel(declaration), "", LSPRange(name))
	}
	binding, id := d.bindingAt(p)
	if target := d.typeSymbolAt(p, binding); target != nil {
		if hover := d.createLocalTypeHoverContents(target); hover != nil {
			return hover
		}
	}
	if binding == nil {
		if target := d.operatorAt(p); target != nil {
			return w.operatorHover(d, target)
		}
		return d.expressionHover(p)
	}
	if binding.ImplicitReceiver() {
		if signature := d.Analysis.ReceiverInvocation(id); signature != nil {
			return invocationHover("method ", signature, LSPRange(id))
		}
		if _, property := binding.Declaration.(*syntax.Variable); property {
			return markdownHover("const "+id.Name+": "+binding.Type, "", LSPRange(id))
		}
		return markdownHover("let "+id.Name+": "+binding.ReceiverTypeLabel(), "", LSPRange(id))
	}
	if current, ok := FilePath(d.URI); ok && binding.Kind == "field" {
		if source := binding.SourcePath(); source != "" && source != current {
			return d.expressionHover(p)
		}
	}
	if imported, ok := binding.Declaration.(*syntax.Import); ok {
		if signatures := d.Analysis.ImportedFunctionSignatures(id); len(signatures) > 0 {
			selected := signatures[0]
			kind := "function "
			if len(d.Analysis.ImportedOverloads[binding.Name]) != 0 {
				kind = "const "
			} else {
				signatures = signatures[:1]
			}
			types := make([]string, len(signatures))
			for i, signature := range signatures {
				types[i] = formatFunctionTypeLabel(signature.Parameters, signature.ReturnType, signature.TypeParameters...)
			}
			label := kind + binding.Name.Name + ": " + strings.Join(types, " | ")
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
	var text, documentation string
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		text = d.functionHoverLabel(node, binding.Type)
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		text = d.methodHoverLabel(node, binding.Type)
		if node.Accessor != "get" {
			text = "method " + text
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.PrimaryParameter:
		text = binding.Name.Name + ": " + valueType
		documentation = readDocumentationFromNamedNode(node)
	default:
		text = name + ": " + binding.HoverType(valueType)
		if class, ok := node.(*syntax.Class); ok {
			documentation = readDocumentation(class.Comments)
		}
	}
	return markdownHover(text, documentation, LSPRange(id))
}

func (d *Document) createLocalTypeHoverContents(target *typeNavigation) *Hover {
	switch declaration := target.declaration.(type) {
	case *syntax.TypeAlias:
		if text := d.Analysis.TypeAliasHoverText(target.name, target.offset); text != "" {
			label := "type " + target.name + formatTypeParameters(declaration.TypeParameters)
			return markdownHover(label+" = "+text, "", target.span)
		}
	case *syntax.Interface:
		if target.location.URI == d.URI {
			token, _, _ := d.Program.BoundaryTokens(declaration.Location())
			label := "interface " + target.name + formatTypeParameters(declaration.TypeParameters)
			return markdownHover(label, readDocumentation(token.Comments()), target.span)
		}
	}
	return nil
}

func markdownHover(text, documentation string, location Range) *Hover {
	markdown := "```typescript\n" + text + "\n```"
	if documentation != "" {
		markdown += "\n\n" + documentation
	}
	return &Hover{Markup{"markdown", markdown}, location}
}

func (d *Document) methodHoverLabel(method *syntax.Method, valueType string) string {
	valueType = d.Analysis.MethodResult(method, valueType)
	if method.Accessor == "get" {
		return method.Name.Name + ": " + valueType
	}
	return method.Name.Name + ": " + formatFunctionTypeLabel(d.parameterLabels(method.Parameters, signatureParameters), valueType)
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
