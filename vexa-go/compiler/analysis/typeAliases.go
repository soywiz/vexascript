package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// TypeImport describes an imported declaration and its original lexical context.
type TypeImport struct {
	Declaration      syntax.Node
	ValueDeclaration *syntax.Variable
	SourcePath       string
	SourceProgram    *syntax.Program
	// LexicalProgram identifies the scope shared by Siblings and the lookup callbacks.
	LexicalProgram    *syntax.Program
	AmbientSignatures []*syntax.Function
	Siblings          []syntax.Node
	PackageDependency bool
	Namespace         func(string) TypeImport
	NamespaceProgram  *syntax.Program
	Lookup            func(string) TypeImport
	LookupTypeModule  func(string) TypeImport
	LookupValueType   func(string) ImportedType
}

type typeAlias struct {
	parameters []*syntax.TypeParameter
	target     string
	scope      *scope
	definition syntax.Node
	object     *syntax.Interface
}

func (r *Result) installTypeImports(file *scope, imports map[string]TypeImport) {
	file.imports = imports
	for name, item := range imports {
		switch declared := item.Declaration.(type) {
		case *syntax.Interface:
			r.Interfaces[name] = declared
		case *syntax.Enum:
			r.Enums[name] = declared
			r.Enums[declared.Name.Name] = declared
		}
	}
}

func (s *scope) importedType(name string) TypeImport {
	if module, members, inline := inlineImportType(name); inline {
		return importedTypeMembers(s.typeModule(module), members)
	}
	if len(s.imports) == 0 && s.lookupImport == nil {
		return TypeImport{}
	}
	base, members, qualified := strings.Cut(name, ".")
	item, found := s.imports[base]
	if !found && s.lookupImport != nil {
		item = s.lookupImport(base)
	}
	if !qualified {
		return item
	}
	return importedTypeMembers(item, strings.Split(members, "."))
}

func (s *scope) typeModule(specifier string) TypeImport {
	for current := s; current != nil; current = current.parent {
		if current.lookupTypeModule != nil {
			return current.lookupTypeModule(specifier)
		}
	}
	return TypeImport{}
}

func inlineImportType(name string) (module string, members []string, valid bool) {
	if !strings.HasPrefix(name, "import(") {
		return "", nil, false
	}
	parts := splitTypeList(name, '.')
	literal, closing := strings.CutSuffix(strings.TrimPrefix(parts[0], "import("), ")")
	if !closing {
		return "", nil, false
	}
	module, err := strconv.Unquote(literal)
	return module, parts[1:], err == nil
}

func importedTypeMembers(item TypeImport, members []string) TypeImport {
	for _, part := range members {
		if item.Namespace == nil {
			return TypeImport{}
		}
		item = item.Namespace(part)
	}
	return item
}

func declarationModule(path string) bool {
	return strings.HasSuffix(path, ".d.ts") || strings.HasSuffix(path, ".d.mts") || strings.HasSuffix(path, ".d.cts")
}

type importedScopeKey struct {
	program *syntax.Program
	path    string
}

func (s *scope) importScope(item TypeImport) *scope {
	key := importedScopeKey{item.LexicalProgram, item.SourcePath}
	if origin := s.importedScopes[key]; origin != nil {
		return origin
	}
	origin := s.parent.child()
	origin.sourcePath = item.SourcePath
	origin.sourceProgram = item.SourceProgram
	origin.lookupImport = item.Lookup
	origin.lookupTypeModule = item.LookupTypeModule
	origin.packageDependency = item.PackageDependency
	origin.lookupValue = item.LookupValueType
	for _, sibling := range item.Siblings {
		switch node := sibling.(type) {
		case *syntax.Namespace:
			origin.registerNamespace(node, declarationModule(item.SourcePath))
		case *syntax.Class:
			origin.declareClassType(node)
		case *syntax.TypeAlias:
			origin.defineAlias(node.Name.Name, node)
		case *syntax.Interface:
			origin.setAlias(node.Name.Name, interfaceAlias(node, origin))
		}
	}
	if item.LexicalProgram != nil {
		if s.importedScopes == nil {
			s.importedScopes = make(map[importedScopeKey]*scope)
		}
		s.importedScopes[key] = origin
	}
	return origin
}

func (s *scope) aliasAt(name string) (typeAlias, bool) {
	if alias, ok := s.aliases[name]; ok {
		return alias, true
	}
	if namespace, local := s.namespaceMember(name); namespace != nil {
		return namespace.aliasAt(local)
	}
	item := s.importedType(name)
	var alias typeAlias
	switch declaration := item.Declaration.(type) {
	case *syntax.TypeAlias:
		alias = typeAlias{parameters: declaration.TypeParameters, target: declaration.TargetType.Name, scope: s.importScope(item), definition: declaration}
	case *syntax.Interface:
		alias = interfaceAlias(declaration, s.importScope(item))
	default:
		return typeAlias{}, false
	}
	s.setAlias(name, alias)
	return alias, true
}

func interfaceAlias(node *syntax.Interface, origin *scope) typeAlias {
	origin = origin.ambientDeclarationScope(node)
	return typeAlias{parameters: node.TypeParameters, target: "object", scope: origin, definition: node, object: node}
}

func (s *scope) defineAlias(name string, node *syntax.TypeAlias) {
	s.setAlias(name, typeAlias{parameters: node.TypeParameters, target: node.TargetType.Name, scope: s, definition: node})
}

func (alias typeAlias) objectPropertySource(name string) (string, syntax.Node) {
	declaration, known := alias.definition.(*syntax.TypeAlias)
	if !known {
		return "", nil
	}
	for owner := alias.scope; owner != nil; owner = owner.parent {
		if owner.sourceProgram != nil {
			if location, found := owner.sourceProgram.ObjectTypePropertyRange(declaration.TargetType.Range, name); found {
				return owner.sourcePath, &syntax.Identifier{Base: syntax.Base{Kind: syntax.IdentifierKind, Range: location}, Name: name}
			}
			break
		}
	}
	return "", nil
}

func (s *scope) setAlias(name string, alias typeAlias) {
	if s.aliases == nil {
		s.aliases = make(map[string]typeAlias)
	}
	s.aliases[name] = alias
}

type aliasReference struct {
	definition syntax.Node
	arguments  string
}

func (alias typeAlias) reference(instance *scope) aliasReference {
	var arguments []string
	names := make(map[typeMember]string)
	for _, parameter := range alias.parameters {
		argument, _ := instance.typeParameter(parameter.Name.Name)
		arguments = append(arguments, argument.boundName(names))
	}
	return aliasReference{definition: alias.definition, arguments: strings.Join(arguments, "\x00")}
}

const maxAliasKeyLength = 4096

func (member typeMember) boundName(names map[typeMember]string) string {
	// An invalid recursive alias can grow its type argument on each visit.
	// Bound the key length as well as the number of active specializations.
	return member.renderBoundName(names, maxAliasKeyLength)
}

// Substitute type parameters while preserving aliases. Editor labels use the
// complete name, while keys for recursive alias detection have a size bound.
func (member typeMember) renderBoundName(names map[typeMember]string, limit int) string {
	if name, found := names[member]; found {
		return name
	}
	names[member] = member.name
	if limit == 0 && member.shape == nil && member.declaration == nil {
		if label, ok := member.completionQueryName(names); ok {
			names[member] = label
			return label
		}
	}
	var name string
	if member.shape != nil {
		name = member.shape.render(func(field typeMember) string { return field.renderBoundName(names, limit) })
	} else {
		name = rewriteTypeNames(member.name, func(name string) (string, bool) {
			argument, found := member.scope.typeParameter(name)
			if !found {
				return "", false
			}
			return argument.renderBoundName(names, limit), true
		})
	}
	if limit > 0 && len(name) > limit {
		name = name[:limit]
	}
	names[member] = name
	return name
}

const maxAliasDepth = 64

func (reference aliasReference) active(seen map[aliasReference]bool) bool {
	return seen[reference] || len(seen) >= maxAliasDepth
}

func (s *scope) resolveType(name string) string {
	return s.resolveAlias(name, make(map[aliasReference]bool))
}

func (member typeMember) comparisonType() typeMember {
	if member.scope == nil || member.shape != nil {
		return member
	}
	if element, readonly, array := arrayType(member.name); array {
		item := (typeMember{name: element, scope: member.scope}).comparisonType()
		member.name = arrayTypeName(item.name, readonly)
		member.scope = item.scope
		return member
	}
	base, arguments := typeReference(member.name)
	if _, _, inline := inlineImportType(base); inline {
		if _, isInterface := member.scope.importedType(base).Declaration.(*syntax.Interface); isInterface {
			return member
		}
	}
	seen := make(map[aliasReference]bool)
	if argument, found := member.scope.typeParameter(member.name); found && argument.scope != nil {
		argument.name = argument.resolvedName(seen)
		return argument
	}
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, found := owner.aliasAt(base)
		if !found || alias.object != nil {
			continue
		}
		if origin, valid := alias.specialize(member.scope, arguments, seen); valid {
			target := typeMember{name: alias.target, scope: origin}
			if branch, ok := target.projectedBranch(seen); ok {
				return branch
			}
			return typeMember{name: origin.resolveAlias(alias.target, seen), scope: origin}
		}
	}
	member.name = member.scope.resolveAlias(member.name, seen)
	return member
}

// Package namespace aliases keep their declared name in diagnostics. Their
// expanded type still determines assignability.
func (member typeMember) diagnosticLabel(fallback string) string {
	if label, named := member.namespaceAliasLabel(); named {
		return label
	}
	return fallback
}

func (member typeMember) namespaceAliasLabel() (string, bool) {
	name := unparenthesizedType(member.name)
	if element, readOnly, array := arrayType(name); array {
		label, found := (typeMember{name: element, scope: member.scope}).namespaceAliasLabel()
		if !found {
			return "", false
		}
		return arrayTypeName(label, readOnly), true
	}
	if element, optional := strings.CutSuffix(name, "?"); optional {
		if label, found := (typeMember{name: element, scope: member.scope}).namespaceAliasLabel(); found {
			return label + "?", true
		}
		return "", false
	}
	base, arguments := typeReference(name)
	if len(arguments) > 0 || !strings.Contains(base, ".") {
		return "", false
	}
	if _, members, inline := inlineImportType(base); inline && len(members) < 2 {
		return "", false
	}
	for owner := member.scope; owner != nil; owner = owner.parent {
		if alias, found := owner.aliasAt(base); found {
			if declaration, ok := alias.definition.(*syntax.TypeAlias); ok && declarationModule(alias.scope.sourcePath) {
				return declaration.Name.Name, true
			}
			break
		}
	}
	return "", false
}

func (member typeMember) unionAlternatives(seen map[aliasReference]bool) []typeMember {
	if member.projection != nil && member.projection.name == member.name {
		return member.projection.branches
	}
	return member.constituents('|', seen)
}

// Keep each constituent in the scope that specialized its enclosing alias.
func (member typeMember) constituents(operator rune, seen map[aliasReference]bool) []typeMember {
	if member.shape != nil || member.name == "" || member.name == "any" {
		return []typeMember{member}
	}
	member.name = unparenthesizedType(member.name)
	if operator == '|' && strings.HasPrefix(member.name, "keyof ") {
		member.name = member.resolvedName(seen)
	}

	if parts := splitTypeList(member.name, operator); len(parts) > 1 {
		var alternatives []typeMember
		for _, part := range parts {
			branch := typeMember{name: part, scope: member.scope}
			alternatives = append(alternatives, branch.constituents(operator, seen)...)
		}
		return alternatives
	}
	base, arguments := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, found := owner.aliasAt(base)
		if !found || alias.object != nil {
			continue
		}
		origin, valid := alias.specialize(member.scope, arguments, seen)
		if !valid {
			continue
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			break
		}
		seen[reference] = true
		alternatives := (typeMember{name: alias.target, scope: origin}).constituents(operator, seen)
		delete(seen, reference)
		if len(alternatives) > 1 {
			return alternatives
		}
		break
	}
	return []typeMember{member}
}

func (s *scope) resolveAlias(name string, seen map[aliasReference]bool) string {
	if argument, ok := s.typeParameter(name); ok {
		return argument.resolvedName(seen)
	}
	if result, conditional := s.conditionalType(name, seen); conditional {
		return result
	}
	for _, operator := range []rune{'|', '&'} {
		if !strings.ContainsRune(name, operator) {
			continue
		}
		if parts := splitTypeList(name, operator); len(parts) > 1 {
			for index, part := range parts {
				parts[index] = s.resolveAlias(part, seen)
			}
			if operator == '&' && len(parts) == 2 {
				if parts[0] == "{}" {
					return nonNullableType(parts[1])
				}
				if parts[1] == "{}" {
					return nonNullableType(parts[0])
				}
			}
			if operator == '|' && len(parts) == 2 && parts[0] == parts[1] {
				return parts[0]
			}
			return strings.Join(parts, " "+string(operator)+" ")
		}
	}
	if inner := unparenthesizedType(name); inner != name {
		return s.resolveAlias(inner, seen)
	}
	if optionalBase, optional := strings.CutSuffix(name, "?"); optional {
		if inner := unparenthesizedType(optionalBase); inner != optionalBase &&
			topLevelTypeIndex(inner, "|") < 0 && topLevelTypeIndex(inner, "&") < 0 && topLevelTypeIndex(inner, "=>") < 0 {
			return inner + "?"
		}
	}
	if strings.HasPrefix(name, "`") {
		if resolved, known := s.templateLiteralType(name, seen); known {
			return resolved
		}
	}
	if target, keys := strings.CutPrefix(name, "keyof "); keys {
		if shape, found := (typeMember{name: target, scope: s}).recordShape(seen, recordWithStringIndex); found {
			return shape.keys()
		}
		return name
	}
	if element, readOnly, array := arrayType(name); array {
		return arrayTypeName(s.resolveAlias(element, seen), readOnly)
	}
	if member, exists := s.indexedTypeMember(name, seen); exists {
		return member.resolvedName(seen)
	}
	if reference, query := strings.CutPrefix(name, "typeof "); query {
		return s.typeQuery(name, reference, seen)
	}
	if elements, tuple := tupleElements(name); tuple {
		for i, element := range elements {
			elements[i] = s.resolveAlias(element, seen)
		}
		resolved := "[" + strings.Join(elements, ", ") + "]"
		if strings.HasPrefix(name, "readonly ") {
			return "readonly " + resolved
		}
		return resolved
	}
	if shape, mapped := s.mappedShape(name, seen); mapped {
		return (typeMember{scope: s, shape: shape}).resolvedName(seen)
	}
	base, args := typeReference(name)
	if len(args) == 0 {
		if owner := s.enumMemberOwner(base); owner != "" {
			return owner
		}
	}
	localAlias := false
	for current := s; current != nil; current = current.parent {
		alias, exists := current.aliasAt(base)
		if !exists {
			continue
		}
		localAlias = true
		origin, valid := alias.specialize(s, args, seen)
		if !valid {
			continue
		}
		if alias.object != nil && (current.namedInterfaces || len(alias.parameters) > 0) {
			break
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			return "any"
		}
		seen[reference] = true
		resolved := origin.resolveAlias(alias.target, seen)
		delete(seen, reference)
		return resolved
	}
	if !localAlias && len(args) == 1 {
		if resolved, known := s.utilityType(base, args[0], seen); known {
			return resolved
		}
	}
	// Keep package type arguments in their declaration form for opaque
	// constructors. Expanding recursive column or schema configurations here
	// materializes every nested field before any member has been requested.
	if !localAlias && len(args) > 0 && s.isPackageDependency() {
		return (typeMember{name: name, scope: s}).renderBoundName(make(map[typeMember]string), 0)
	}
	if len(args) > 0 {
		for i, argument := range args {
			args[i] = s.resolveAlias(argument, seen)
		}
		return base + "<" + strings.Join(args, ", ") + ">"
	}
	return s.substituteArguments(name, seen)
}

func awaitedUtilityType(name string) string {
	if members := splitTypeList(name, '|'); len(members) > 1 {
		for i, member := range members {
			members[i] = awaitedUtilityType(member)
		}
		return joinedTypeUnion(members)
	}
	base, arguments := typeReference(name)
	if len(arguments) == 1 && (base == "Promise" || base == "PromiseLike") {
		return awaitedUtilityType(arguments[0])
	}
	return name
}

func nonNullableType(name string) string {
	if name == "unknown" {
		return "{}"
	}
	var retained []string
	for _, member := range splitTypeList(strings.TrimSuffix(name, "?"), '|') {
		if member != "null" && member != "undefined" && member != "void" {
			retained = append(retained, member)
		}
	}
	if len(retained) == 0 {
		return "never"
	}
	return strings.Join(retained, " | ")
}

func typeReference(name string) (string, []string) {
	base, args, generic := strings.Cut(name, "<")
	if generic && strings.HasSuffix(args, ">") {
		return base, splitTypeList(strings.TrimSuffix(args, ">"), ',')
	}
	return name, nil
}

func (s *scope) typeParameter(name string) (typeMember, bool) {
	for current := s; current != nil; current = current.parent {
		if value, found := current.arguments[name]; found {
			return value, true
		}
		if _, shadowed := current.aliases[name]; shadowed {
			break
		}
	}
	return typeMember{}, false
}

func (s *scope) lexicalTypeParameter(name string) (*syntax.TypeParameter, *scope) {
	if !typeIdentifier(name) {
		return nil, nil
	}
	for current := s; current != nil; current = current.parent {
		for _, parameter := range current.declaredTypeParameters {
			if parameter.Name.Name == name {
				return parameter, current
			}
		}
		if _, shadowed := current.aliases[name]; shadowed || current.classDeclarations[name] != nil {
			break
		}
	}
	return nil, nil
}

func (s *scope) substituteArguments(name string, seen map[aliasReference]bool) string {
	for current := s; current != nil; current = current.parent {
		if len(current.arguments) != 0 {
			// A structural type can project the same parameter many times.
			// Reuse its resolution only within this scope and recursion path.
			resolved := make(map[string]string)
			return rewriteTypeNames(name, func(identifier string) (string, bool) {
				argument, known := s.typeParameter(identifier)
				if !known {
					return "", false
				}
				if prior, found := resolved[identifier]; found {
					return prior, true
				}
				replacement := argument.resolvedName(seen)
				resolved[identifier] = replacement
				return replacement, true
			})
		}
	}
	return name
}

func (alias typeAlias) specialize(caller *scope, args []string, seen map[aliasReference]bool) (*scope, bool) {
	return alias.scope.bindTypeArguments(alias.parameters, caller, args, seen)
}

func (s *scope) bindTypeArguments(parameters []*syntax.TypeParameter, caller *scope, args []string, seen map[aliasReference]bool) (*scope, bool) {
	if len(parameters) < len(args) {
		return nil, false
	}
	if len(parameters) == 0 {
		return s, true
	}
	origin := s.child()
	origin.arguments = make(map[string]typeMember, len(parameters))
	for i, parameter := range parameters {
		if i < len(args) {
			origin.arguments[parameter.Name.Name] = caller.scopedArgument(args[i], seen)
			continue
		}
		if parameter.DefaultType == nil {
			return nil, false
		}
		// A default can refer to earlier parameters. Keep its lexical context
		// separate from later bindings so malformed defaults cannot form cycles.
		previous := origin
		origin = previous.child()
		origin.arguments = map[string]typeMember{parameter.Name.Name: previous.scopedArgument(parameter.DefaultType.Name, seen)}
	}
	return origin, true
}

func (s *scope) scopedArgument(name string, seen map[aliasReference]bool) typeMember {
	if argument, found := s.typeParameter(name); found {
		return argument
	}
	if reference, query := strings.CutPrefix(name, "typeof "); query {
		if member, resolved := s.queriedType(reference, seen); resolved {
			return member
		}
	}
	if member, found := s.indexedTypeMember(name, seen); found {
		return member
	}
	return typeMember{name: name, scope: s}
}

func typeIdentifier(name string) bool {
	return name != "" && strings.Trim(name, "_$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") == ""
}
