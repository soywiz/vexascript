package analysis

import "github.com/soywiz/vexascript/internal/syntax"

// ClassMember retains declaration-derived type information and completion order.
type ClassMember struct {
	Name    string
	Binding *Binding
	Group   string
}

func (r *Result) ClassMembers(receiver syntax.Node) []ClassMember {
	receiverClass := r.Types[receiver]
	static := false
	if name, ok := receiver.(*syntax.Identifier); ok {
		binding := r.Bindings[name]
		static = binding != nil && binding.Kind == "class"
	}

	var members []ClassMember
	seenClasses := make(map[string]bool)
	seenNames := make(map[string]bool)
	add := func(name string, binding *Binding, group string) {
		if !seenNames[name] {
			members = append(members, ClassMember{name, binding, group})
			seenNames[name] = true
		}
	}
	for name := receiverClass; name != "" && !seenClasses[name]; {
		info := r.classes[name]
		if info.Declaration == nil {
			break
		}
		seenClasses[name] = true
		propertyGroup, fieldGroup := "2", "2"
		if name == receiverClass {
			propertyGroup, fieldGroup = "0", "1"
		}
		if !static {
			for _, parameter := range info.Declaration.PrimaryParameters {
				if parameter.DeclarationKind == "val" || parameter.DeclarationKind == "var" {
					add(parameter.Name.Name, info.Members[parameter.Name.Name], propertyGroup)
				}
			}
			for _, declaration := range info.Declaration.Members {
				method, ok := declaration.(*syntax.Method)
				if !ok || method.Name.Name != "constructor" {
					continue
				}
				for _, parameter := range method.Parameters {
					if parameter.AccessModifier != "" || parameter.Readonly {
						if id, ok := parameter.Name.(*syntax.Identifier); ok {
							add(id.Name, info.Members[id.Name], propertyGroup)
						}
					}
				}
			}
			add("constructor", nil, "2")
		}
		for _, node := range info.Declaration.Members {
			switch member := node.(type) {
			case *syntax.Field:
				if member.Static == static {
					add(member.Name.Name, info.Members[member.Name.Name], fieldGroup)
				}
			case *syntax.Method:
				if member.Static == static && member.Name.Name != "constructor" && member.Operator == "" {
					add(member.Name.Name, info.Members[member.Name.Name], "2")
				}
			}
		}
		name = info.Parent
	}
	return members
}
