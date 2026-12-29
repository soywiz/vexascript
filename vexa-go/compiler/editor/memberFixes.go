package editor

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var missingClassMemberMessage = regexp.MustCompile(`^Property '([A-Za-z_][A-Za-z0-9_]*)' does not exist on type '(.+)'$`)

func (w Workspace) CreateMemberActions(document *Document, diagnostics []ActionDiagnostic) []CodeAction {
	if document == nil || document.Program == nil || len(diagnostics) == 0 {
		return nil
	}
	hierarchy := newMethodHierarchy(w, document)
	var actions []CodeAction
	type memberTarget struct {
		owner *methodType
		name  string
	}
	seen := make(map[memberTarget]bool)
	for _, diagnostic := range diagnostics {
		if diagnostic.Source != "vexa-sema" {
			continue
		}
		match := missingClassMemberMessage.FindStringSubmatch(diagnostic.Message)
		if match == nil {
			continue
		}
		name, typeName := match[1], match[2]
		className, _, _ := strings.Cut(typeName, "<")
		owner := hierarchy.resolveType(hierarchy.path, typeName, false)
		target := memberTarget{owner, name}
		if owner == nil || seen[target] || hierarchy.classHasMember(owner, name) {
			continue
		}
		file := hierarchy.document(owner.path)
		class := file.classDeclarations()[owner.name]
		if class == nil {
			continue
		}
		_, last, found := file.Program.BoundaryTokens(class.Range)
		if !found {
			continue
		}
		inferred := document.inferMissingMemberType(diagnostic.Range, name)
		declaration := "  " + name + ": " + inferred
		edit := insertionAt(last.Range.End, " {\n"+declaration+"\n}")
		if last.Kind == lexer.Symbol && last.Value.String() == "}" {
			text := "\n" + declaration
			if len(class.Members) == 0 {
				text += "\n"
			}
			edit = insertionAt(last.Range.Start, text)
		}
		seen[target] = true
		title := fmt.Sprintf("Create member '%s' in class '%s'", name, className)
		actions = append(actions, file.quickFix(title, edit))
	}
	return actions
}

func (h *methodHierarchy) classHasMember(owner *methodType, name string) bool {
	seen := make(map[*methodType]bool)
	for current := owner; current != nil && !seen[current]; {
		seen[current] = true
		if current.method(name).name != nil {
			return true
		}
		for _, member := range current.members {
			if field, ok := member.(*syntax.Field); ok && field.Name.Name == name {
				return true
			}
		}
		if class := h.document(current.path).classDeclarations()[current.name]; class != nil {
			for _, parameter := range class.PrimaryParameters {
				if parameter.Name.Name == name {
					return true
				}
			}
		}
		if current.base == nil {
			break
		}
		current = h.resolveType(current.path, current.base.Name, false)
	}
	return false
}

func (d *Document) inferMissingMemberType(span Range, name string) string {
	inferred := "unknown"
	if d.Analysis == nil {
		return inferred
	}
	match := func(node syntax.Node) bool {
		if member, ok := node.(*syntax.Member); ok && !member.Computed {
			if property, ok := member.Property.(*syntax.Identifier); ok {
				return property.Name == name && containsRange(span, LSPRange(property))
			}
		}
		return false
	}
	valueType := func(node syntax.Node) string {
		if found := d.Analysis.Types[node]; found != "" {
			return found
		}
		return "unknown"
	}
	syntax.Walk(d.Program, func(node syntax.Node) {
		switch node := node.(type) {
		case *syntax.Binary:
			if node.Kind == syntax.AssignmentExpression && match(node.Left) {
				inferred = valueType(node.Right)
			}
		case *syntax.Call:
			if match(node.Callee) {
				parameters := make([]string, len(node.Args))
				for index, argument := range node.Args {
					parameters[index] = fmt.Sprintf("arg%d: %s", index+1, valueType(argument))
				}
				inferred = "(" + strings.Join(parameters, ", ") + ") => unknown"
			}
		}
	})
	return inferred
}
