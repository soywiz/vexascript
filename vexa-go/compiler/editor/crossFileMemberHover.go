package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Hover includes the module and member information available to the language server.
func (w Workspace) Hover(doc *Document, pos Position) *Hover {
	if hover := w.ImportPathHover(doc, pos); hover != nil {
		return hover
	}
	if doc.Analysis == nil {
		return nil
	}
	if opening, closing, found := doc.openingJSXReference(pos); found {
		if hover := w.Hover(doc, opening); hover != nil {
			hover.Range = closing
			return hover
		}
		return nil
	}
	if navigation := w.namedArgumentNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := w.baseConstructorNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := doc.runtimeConstructorNavigation(pos); navigation != nil {
		return navigation.hover()
	}
	var result *Hover
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if reference, ok := node.(*syntax.PropertyReference); ok && LSPRange(reference.Property).contains(pos) {
			if binding := doc.Analysis.Bindings[reference.Property]; binding != nil {
				result = w.boundMemberHover(doc, reference.Property, binding, binding.Type)
			}
		}
		if member, ok := node.(*syntax.Member); ok && !member.Computed {
			if name, ok := member.Property.(*syntax.Identifier); ok && LSPRange(name).contains(pos) {
				if binding := doc.Analysis.Bindings[name]; binding != nil {
					valueType := doc.Analysis.Types[member]
					if valueType == "" || valueType == "any" || valueType == "unknown" {
						valueType = binding.Type
					}
					result = w.boundMemberHover(doc, name, binding, valueType)
				} else {
					if extension, ok := doc.Analysis.MemberExtension(member); ok && extension.Getter {
						if property, ok := extension.Declaration.(*syntax.Variable); ok {
							owner := doc
							if path := extension.SourcePath(); path != "" && URI(path) != doc.URI {
								owner = w.document(path)
							}
							documentation := ""
							if owner != nil && owner.Program != nil {
								first, _, _ := owner.Program.BoundaryTokens(property.Location())
								documentation = readDocumentation(first.Comments())
							}
							result = markdownHover(name.Name+": "+doc.Analysis.MemberHoverType(member), documentation, LSPRange(name))
							return false
						}
					}
					signature := doc.Analysis.ReceiverInvocation(member)
					if signature == nil {
						signature = doc.Analysis.ResolvedMemberInvocation(member)
					}
					if signature == nil {
						signature = doc.Analysis.RuntimeMemberInvocation(member)
					}
					if signature != nil {
						result = invocationHover("", signature, LSPRange(name))
					} else if value := doc.Analysis.MemberHoverType(member); value != "" && value != "unknown" {
						var documentation string
						if definition, known := doc.Analysis.RuntimeMemberDeclaration(member); known {
							documentation = readDocumentation(definition.Comments)
						}
						result = markdownHover(name.Name+": "+value, documentation, LSPRange(name))
					}
				}
			}
		}
		return result == nil
	}, nil)
	if result != nil {
		return result
	}
	if path, ok := FilePath(doc.URI); ok {
		if target, label, span := w.inlineImportTypeReference(path, doc, pos); target != nil {
			return markdownHover(label, "", span)
		}
	}
	if navigation := w.typeQueryNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := doc.typeNavigationAt(pos); navigation != nil {
		if strings.Contains(navigation.name, ".") {
			return markdownHover("type "+navigation.name, "", navigation.span)
		}
		if _, class := navigation.declaration.(*syntax.Class); class && navigation.heritage && navigation.location.URI != doc.URI {
			return markdownHover("variable "+navigation.name+": "+navigation.name, "", navigation.span)
		}
	}
	return w.localHover(doc, pos)
}

func invocationHover(prefix string, signature *analysis.InvocationSignature, location Range) *Hover {
	label := prefix + signature.Name + ": " + formatFunctionTypeLabel(signature.Parameters, signature.ReturnType)
	return markdownHover(label, readDocumentation(signature.Comments), location)
}

func (w Workspace) boundMemberHover(doc *Document, name *syntax.Identifier, binding *analysis.Binding, valueType string) *Hover {
	location := LSPRange(name)
	switch declaration := binding.Declaration.(type) {
	case *syntax.Method:
		return markdownHover(doc.methodHoverLabel(declaration, valueType), readDocumentation(declaration.Comments), location)
	case *syntax.PrimaryParameter:
		return markdownHover(name.Name+": "+valueType, "", location)
	case *syntax.Field:
		owner := doc
		if target := w.memberReferenceTarget(doc, binding); target.doc != nil {
			owner = target.doc
			declaration, _ = target.binding.Declaration.(*syntax.Field)
		}
		if declaration != nil {
			first, _, _ := owner.Program.BoundaryTokens(declaration.Location())
			return markdownHover(name.Name+": "+valueType, readDocumentation(first.Comments()), location)
		}
	}
	return nil
}
