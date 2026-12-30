package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

const NullableAccessMessage = "Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'"

// MemberDeclaration returns the resolved declaration behind a member access.
func (r *Result) MemberDeclaration(member *syntax.Member) syntax.Node {
	if name, ok := member.Property.(*syntax.Identifier); ok && !member.Computed {
		if binding := r.Bindings[name]; binding != nil {
			return binding.Declaration
		}
		return r.typeMembers[member].method
	}
	return nil
}

func (r *Result) checkNullableMemberAccess(member *syntax.Member, receiver string) {
	if r.skipTypeChecks || member.NonNullAsserted || syntax.IsOptionalChain(member) || !nullishUnion(receiver) {
		return
	}
	span, found := r.program.MemberAccessRange(member)
	if !found {
		return
	}
	r.Issues = append(r.Issues, Issue{
		Code: "MYL2019", Range: span, Message: NullableAccessMessage,
	})
}

func (r *Result) optionalExpressionType(node syntax.Node, valueType string) string {
	if valueType == "any" || valueType == "unknown" {
		return valueType
	}
	if member := r.typeMembers[node]; member.scope != nil {
		member.name = joinedTypeUnion([]string{member.name, "undefined"})
		r.typeMembers[node] = member
	}
	return joinedTypeUnion([]string{valueType, "undefined"})
}

func isNullishType(name string) bool {
	return name == "null" || name == "undefined" || name == "void"
}

func nullishUnion(name string) bool {
	if strings.HasSuffix(name, "?") && !strings.ContainsRune(name, '|') {
		return true
	}
	options := splitTypeList(name, '|')
	if len(options) < 2 {
		return false
	}
	for _, option := range options {
		if isNullishType(option) {
			return true
		}
	}
	return false
}

func (r *Result) checkMissingMember(expression *syntax.Member, property *syntax.Identifier, receiver string, scope *scope, missingOn string) bool {
	if r.skipTypeChecks {
		return false
	}
	if receiver == "unknown" {
		if source, ok := expression.Object.(*syntax.Identifier); ok {
			if binding := r.Bindings[source]; binding != nil && binding.unresolvedType {
				return true
			}
		}
	}
	member := r.expressionType(expression.Object, scope)
	base, _ := typeReference(receiver)
	class, origin := member.scope.classType(base)
	if class == nil {
		class = r.classes[base].Declaration
	}
	missing := receiver == "unknown" || isNullishType(receiver)
	if property.Name != "constructor" && class != nil && class.ExtendsType == nil &&
		len(class.Delegates) == 0 && len(class.ImplementsTypes) == 0 {
		missing = !class.Declared
		if origin.isPackageDependency() {
			// A package class can be merged with an interface. Only report
			// absence when the declaration supplies a complete member list.
			merged := origin.aliases[class.Name.Name]
			existing, _ := declaredClassMember(class, origin, property.Name)
			missing = merged.object == nil && existing == nil
			receiver = base
		}
	}
	if !missing && property.Name != "constructor" {
		if class != nil && origin.isPackageDependency() && class.ExtendsType != nil {
			missing = missingPackageClassMember(class, origin, property.Name)
			receiver = base
		} else if class == nil {
			if name, absent := r.missingPackageMember(expression.Object, property.Name, member, scope); absent {
				receiver, missing = name, true
			}
		}
	}
	if missing {
		r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, receiver)
		return true
	}
	if r.imports == nil && unresolvedExtensionImport(scope.lookup(property.Name)) {
		return false
	}
	metadata, isMember := expression.Object.(*syntax.Member)
	if missingOn != "" {
		receiver = missingOn
	}
	if missingOn != "" || missingPrimitiveMember(receiver, property.Name) || isMember && metadata.ImportMetadata() {
		r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, receiver)
		return true
	}
	if member.shape != nil && len(member.shape.fields) != 0 {
		actual := member.resolvedName(make(map[aliasReference]bool))
		r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, actual)
		return true
	}
	if member.shape == nil && member.hasCheckableInterface() {
		if record, known := member.record(make(map[aliasReference]bool)); known {
			if _, exists := record.field(property.Name); !exists {
				interfaceName, _ := typeReference(member.name)
				r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, interfaceName)
				return true
			}
		}
	}
	actual := r.TextualType(expression.Object)
	narrowed := assertedNonNullType(actual)
	if !strings.Contains(narrowed, "|") && narrowed != actual {
		base, _ := typeReference(narrowed)
		if r.Interface(base) != nil {
			r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, actual)
			return true
		}
	}
	return false
}

// A package can supplement a class via declaration merging. Check inherited
// members and merged fields before diagnosing a miss on a derived class.
func missingPackageClassMember(class *syntax.Class, origin *scope, name string) bool {
	if existing, _ := declaredClassMember(class, origin, name); existing != nil {
		return false
	}
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] {
		seen[class] = true
		if len(class.Delegates) != 0 {
			return false
		}
		if merged := origin.aliases[class.Name.Name]; merged.object != nil {
			// The class hierarchy is checked here. An unresolved mixin, unlike
			// a skipped completion source, cannot prove a member is absent.
			declaration := *merged.object
			declaration.ExtendsTypes = nil
			for _, parent := range merged.object.ExtendsTypes {
				if class.ExtendsType == nil || parent.Name != class.ExtendsType.Name {
					declaration.ExtendsTypes = append(declaration.ExtendsTypes, parent)
				}
			}
			fields, known := interfaceShape(&declaration, merged.scope, make(map[aliasReference]bool), recordWithStringIndex)
			if !known || !fields.excludes(name) {
				return false
			}
		}
		if class.ExtendsType == nil {
			return true
		}
		class, origin = origin.classType(origin.parentName(class))
	}
	return false
}

func (shape *typeShape) excludes(name string) bool {
	if _, open := shape.field("[string]"); open {
		return false
	}
	_, found := shape.field(name)
	return !found
}

func (r *Result) missingPackageMember(object syntax.Node, name string, value typeMember, caller *scope) (string, bool) {
	root, path := importedCalleeName(object)
	if binding := r.Bindings[root]; binding != nil {
		if _, imported := binding.Declaration.(*syntax.Import); imported {
			for current := caller; current != nil; current = current.parent {
				item := current.importedType(path)
				if item.PackageDependency && item.NamespaceProgram != nil && item.Namespace != nil {
					export := item.Namespace(name)
					return path, export.Declaration == nil && export.ValueDeclaration == nil && export.Namespace == nil
				}
			}
		}
	}
	if alias := value.declarationAlias(); alias.definition == nil || !alias.scope.isPackageDependency() || alias.object != nil {
		return "", false
	}
	parts := value.unionAlternatives(make(map[aliasReference]bool))
	if len(parts) < 2 {
		parts = value.constituents('&', make(map[aliasReference]bool))
		if len(parts) < 2 {
			return "", false
		}
	}
	// Only diagnose definite absence. An open index signature or an
	// unresolved constituent could still supply the requested field.
	for _, part := range parts {
		base, _ := typeReference(part.name)
		if class, origin := part.scope.classType(base); class != nil {
			if !missingPackageClassMember(class, origin, name) {
				return "", false
			}
		} else if fields, known := part.recordShape(make(map[aliasReference]bool), recordWithStringIndex); !known || !fields.excludes(name) {
			return "", false
		}
	}
	base, _ := typeReference(value.name)
	return base, true
}

// Standalone analysis has no module graph. Only an unresolved named
// value import could still provide an extension in that case.
func unresolvedExtensionImport(binding *Binding) bool {
	if binding == nil {
		return false
	}
	decl, ok := binding.Declaration.(*syntax.Import)
	if !ok || decl.TypeOnly {
		return false
	}
	for _, spec := range decl.Specifiers {
		if !spec.TypeOnly && spec.BoundName() == binding.Name {
			return true
		}
	}
	return false
}

func (member typeMember) hasCheckableInterface() bool {
	base, _ := typeReference(member.name)
	for origin := member.scope; origin != nil; origin = origin.parent {
		if alias, known := origin.aliasAt(base); known {
			// Ambient and runtime declarations may contribute just one
			// fragment of a merged interface. Its absent fields are inconclusive.
			return alias.object != nil && (alias.scope.isPackageDependency() ||
				alias.scope.sourceProgram != nil && !alias.object.Declared)
		}
	}
	return false
}

func (r *Result) checkClassMemberAccess(expression *syntax.Member, name *syntax.Identifier, receiver string, scope *scope) {
	if r.skipTypeChecks || name.Name == "constructor" || !typeIdentifier(receiver) {
		return
	}
	class, origin := scope.classType(receiver)
	if class == nil {
		return
	}
	staticAccess := false
	if id, ok := expression.Object.(*syntax.Identifier); ok {
		binding := r.Bindings[id]
		staticAccess = binding != nil && binding.Kind == "class"
	}
	declaration, owner := classMemberForAccess(class, origin, name.Name, staticAccess)
	if declaration == nil {
		return
	}
	access, static := classMemberAccess(declaration)
	if staticAccess && !static {
		r.addIssue(name, "MYL2000", "Member '%s' is not static and cannot be accessed on class '%s'", name.Name, receiver)
		return
	}
	if scope.canAccessClassMember(owner, access) {
		return
	}
	if access == "private" {
		r.addIssue(name, "MYL2000", "Member '%s' is private and can only be accessed within class '%s'", name.Name, owner.Name.Name)
	} else {
		r.addIssue(name, "MYL2000", "Member '%s' is protected and can only be accessed within class '%s' or its subclasses", name.Name, owner.Name.Name)
	}
}

func (s *scope) canAccessClassMember(owner *syntax.Class, access string) bool {
	if access != "private" && access != "protected" {
		return true
	}
	for current := s; current != nil; current = current.parent {
		if active := current.enclosingClass; active != nil {
			return active == owner || access == "protected" && classExtends(active, current, owner)
		}
	}
	return false
}

func classMemberAccess(declaration syntax.Node) (access string, static bool) {
	var name string
	switch declaration := declaration.(type) {
	case *syntax.PrimaryParameter:
		access = declaration.AccessModifier
	case *syntax.Parameter:
		access = declaration.AccessModifier
	case *syntax.Field:
		name, access, static = declaration.Name.Name, declaration.AccessModifier, declaration.Static
	case *syntax.Method:
		name, access, static = declaration.Name.Name, declaration.AccessModifier, declaration.Static
	}
	if strings.HasPrefix(name, "#") {
		access = "private"
	}
	return access, static
}

func declaredClassMember(class *syntax.Class, origin *scope, name string) (syntax.Node, *syntax.Class) {
	return classMemberForAccess(class, origin, name, false)
}

func classMemberForAccess(class *syntax.Class, origin *scope, name string, preferStatic bool) (syntax.Node, *syntax.Class) {
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] {
		seen[class] = true
		if preferStatic {
			for _, member := range class.Members {
				switch m := member.(type) {
				case *syntax.Field:
					if m.Static && m.Name.Name == name {
						return m, class
					}
				case *syntax.Method:
					if m.Static && m.Name.Name == name {
						return m, class
					}
				}
			}
		}
		for _, parameter := range class.PrimaryParameters {
			if parameter.Name.Name == name {
				return parameter, class
			}
		}
		for _, member := range class.Members {
			switch member := member.(type) {
			case *syntax.Field:
				if member.Name.Name == name {
					return member, class
				}
			case *syntax.Method:
				if member.Name.Name == name {
					return member, class
				}
				if member.Name.Name == "constructor" {
					for _, parameter := range member.Parameters {
						if identifier, ok := parameter.Name.(*syntax.Identifier); ok && identifier.Name == name &&
							(parameter.AccessModifier != "" || parameter.Readonly) {
							return parameter, class
						}
					}
				}
			}
		}
		class, origin = origin.classType(origin.parentName(class))
	}
	return nil, nil
}
