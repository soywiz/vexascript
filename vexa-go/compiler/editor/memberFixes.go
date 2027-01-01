package editor

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
		inferred := document.inferMissingMember(diagnostic.Range, name)
		kind := "member"
		declaration := "  " + name + ": " + inferred.ValueType
		if inferred.Method {
			kind = "method"
			keyword := project.FunctionDeclaration(filepath.Dir(owner.path))
			declaration = "  " + methodStub(fmt.Sprintf("%s %s(%s): %s", keyword, name, inferred.Parameters, inferred.ValueType))
		}
		edit := insertionAt(last.Range.End, " {\n"+declaration+"\n}")
		if last.Kind == lexer.Symbol && last.Value.String() == "}" {
			text := "\n" + declaration
			if len(class.Members) == 0 {
				text += "\n"
			}
			edit = insertionAt(last.Range.Start, text)
		}
		seen[target] = true
		title := fmt.Sprintf("Create %s '%s' in class '%s'", kind, name, className)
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

func (d *Document) inferMissingMember(span Range, name string) analysis.MemberSignature {
	inferred := analysis.MemberSignature{ValueType: "unknown"}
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
				inferred.ValueType = valueType(node.Right)
			}
		case *syntax.Call:
			if match(node.Callee) {
				parameters := make([]string, len(node.Args))
				for index, argument := range node.Args {
					key := fmt.Sprintf("arg%d", index+1)
					if named, ok := argument.(*syntax.NamedArgument); ok {
						key, argument = named.Name.Name, named.Value
					}
					parameters[index] = key + ": " + valueType(argument)
				}
				inferred.Method = true
				inferred.Parameters = strings.Join(parameters, ", ")
			}
		}
	})
	return inferred
}
