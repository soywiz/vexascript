package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (doc *Document) memberAt(position Position) *syntax.Member {
	member, _ := doc.fieldAt(position)
	return member
}

// Decode the key on the cursor path before resolving its owner. A position
// outside a field (including the opening import) needs no property lookups.
func (doc *Document) fieldAt(position Position) (*syntax.Member, *fieldKey) {
	var target *syntax.Member
	var selected *fieldKey
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if selected != nil || !LSPRange(node).contains(position) {
			return false
		}
		var key fieldKey
		var known bool
		switch n := node.(type) {
		case *syntax.Member:
			key, known = staticFieldKey(n.Property, n.Computed)
		case *syntax.ObjectEntry:
			if !n.Shorthand {
				key, known = staticFieldKey(n.Key, n.Computed)
			}
		case *syntax.InterfaceProperty:
			key, known = staticFieldKey(n.Name, false)
		}
		if known && key.span.contains(position) {
			target, _ = node.(*syntax.Member)
			selected = &key
			return false
		}
		// Inline object types store their nested fields in the annotation's tokens.
		for _, annotation := range typeAnnotations(node) {
			if annotation != nil && LSPRange(annotation).contains(position) && strings.HasPrefix(annotation.Name, "{") {
				if token, ok := doc.Program.TypeIdentifierAt(annotation.Range, position.Line, position.Character); ok {
					selected = &fieldKey{token.Value.String(), FromSourceRange(token.Range)}
					return false
				}
			}
		}
		return true
	}, nil)
	return target, selected
}

func (doc *Document) sourcedMember(member *syntax.Member) *Location {
	if doc.Analysis == nil || member == nil {
		return nil
	}
	if file, declaration := doc.Analysis.MemberSource(member); declaration != nil && file != "" {
		location := URI(file)
		_, extension := doc.Analysis.MemberExtension(member)
		// Optional receivers may retain the field source even when the
		// property itself has no binding. Require the exact declaration.
		if id, ok := declaration.(*syntax.Identifier); ok {
			if binding := doc.Analysis.Bindings[id]; binding != nil && id == binding.Name {
				switch binding.Declaration.(type) {
				case *syntax.Field, *syntax.PrimaryParameter:
					return &Location{location, LSPRange(id)}
				}
			}
		}
		if location != doc.URI || extension {
			return &Location{location, LSPRange(declaration)}
		}
	}
	return nil
}

func (doc *Document) localPropertyDefinition(member *syntax.Member) *Location {
	var path []string
	var annotation *syntax.Identifier
	for member != nil {
		key, known := staticFieldKey(member.Property, member.Computed)
		if member.Computed && !known {
			if !strings.HasSuffix(doc.Analysis.TextualType(member.Object), "[]") {
				return nil
			}
		} else {
			if field := doc.localInterfaceProperty(member); field != nil {
				if len(path) == 0 {
					return &Location{doc.URI, LSPRange(field.Name)}
				}
				annotation = field.TypeAnnotation
				break
			}
			if !known {
				return nil
			}
			path = append(path, key.name)
		}
		if id, ok := member.Object.(*syntax.Identifier); ok {
			annotation = doc.bindingObjectType(id)
		}
		member, _ = member.Object.(*syntax.Member)
	}
	if annotation != nil {
		slices.Reverse(path)
		if span, found := doc.Program.ObjectTypePropertyPath(annotation.Location(), path); found {
			return &Location{doc.URI, FromSourceRange(span)}
		}
	}
	return nil
}
