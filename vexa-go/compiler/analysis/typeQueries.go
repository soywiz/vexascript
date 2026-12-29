package analysis

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (s *scope) typeQuery(name, reference string, seen map[aliasReference]bool) string {
	if member, found := s.queriedType(reference, seen); found {
		return member.resolvedName(seen)
	}
	return name
}

func (s *scope) queriedType(reference string, seen map[aliasReference]bool) (typeMember, bool) {
	for current := s; current != nil; current = current.parent {
		if namespace, local := current.namespaceMember(reference); namespace != nil {
			if member := namespace.queryValueType(local); member.scope != nil {
				return member, true
			}
		}
	}
	parts := strings.Split(reference, ".")
	member := typeMember{}
	if module, members, inline := inlineImportType(reference); inline {
		if len(members) == 0 {
			return typeMember{}, false
		}
		member = s.importedQueryValue(s.typeModule(module), members[0])
		parts = members
	} else {
		member = s.queryValueType(parts[0])
	}
	if member.name == "" || member.name == "any" || strings.HasPrefix(member.name, "typeof ") {
		return typeMember{}, false
	}
	for _, property := range parts[1:] {
		var exists bool
		member, exists = member.at(strconv.Quote(property), seen)
		if !exists {
			return typeMember{}, false
		}
	}
	return member, true
}

func (s *scope) importedQueryValue(module TypeImport, export string) typeMember {
	item := importedTypeMembers(module, []string{export})
	if item.LookupValueType == nil {
		return typeMember{}
	}
	name := export
	switch declaration := item.Declaration.(type) {
	case *syntax.Function:
		name = declaration.Name.Name
	case *syntax.Class:
		name = declaration.Name.Name
	}
	if item.ValueDeclaration != nil {
		if identifier, ok := item.ValueDeclaration.Name.(*syntax.Identifier); ok {
			name = identifier.Name
		}
	}
	value := item.LookupValueType(name)
	if value.member.scope != nil || value.Type == "" {
		return value.member
	}
	origin := s.importScope(item)
	if function, ok := item.Declaration.(*syntax.Function); ok {
		return functionTypeQuery(function, value.Type, origin)
	}
	return typeMember{name: value.Type, scope: origin}
}

func (s *scope) queryValueType(name string) typeMember {
	for current := s; current != nil; current = current.parent {
		binding := current.names[name]
		var imported bool
		if binding != nil {
			_, imported = binding.Declaration.(*syntax.Import)
		}
		if binding == nil || imported {
			item := current.importedType(name)
			// Project explicit declaration types in their own module. A
			// precomputed value may already have lost the import bindings.
			if variable := item.ValueDeclaration; variable != nil && variable.TypeAnnotation != nil && declarationModule(item.SourcePath) {
				if _, simple := variable.Name.(*syntax.Identifier); simple {
					return typeMember{name: variable.TypeAnnotation.Name, scope: current.importScope(item)}
				}
			}
			if function, callable := item.Declaration.(*syntax.Function); callable {
				origin := current.importScope(item)
				result := "any"
				if function.ReturnType != nil {
					result = callableResult(function.ReturnType.Name, function.Async || function.Sync, function.Generator)
				} else if binding != nil {
					result = binding.Type
				}
				return functionTypeQuery(function, result, origin)
			}
		}
		if binding != nil {
			if binding.member.scope != nil {
				return binding.member
			}
			if function, callable := binding.Declaration.(*syntax.Function); callable {
				return functionTypeQuery(function, binding.Type, current)
			}
			if binding.Type == "object" {
				var annotation *syntax.Identifier
				switch declaration := binding.Declaration.(type) {
				case *syntax.Variable:
					annotation = declaration.TypeAnnotation
				case *syntax.Parameter:
					annotation = declaration.TypeAnnotation
				}
				if annotation != nil {
					return typeMember{name: annotation.Name, scope: current}
				}
			}
			return typeMember{name: binding.Type, scope: current}
		}
		if current.lookupValue != nil {
			if result := current.lookupValue(name); result.Type != "" {
				if result.member.scope != nil {
					return result.member
				}
				return typeMember{name: result.Type, scope: current}
			}
		}
	}
	return typeMember{}
}

func functionTypeQuery(function *syntax.Function, result string, origin *scope) typeMember {
	if len(function.TypeParameters) != 0 {
		if bound, ok := origin.bindTypeArguments(function.TypeParameters, origin, nil, make(map[aliasReference]bool)); ok {
			origin = bound
		}
	}
	returned := typeMember{name: result, scope: origin}
	contract := contractMember{method: true, parameters: function.Parameters, typeRef: returned}
	return typeMember{name: contract.label(), scope: origin, method: function, declaration: function.Name}
}

// A projected union may include relative imports from different modules.
// Keep those branches until the next member access. A pointer keeps the
// enclosing typeMember comparable for the resolution caches.
type projectedUnion struct {
	name     string
	branches []typeMember
}

// Keep a shared declaration only when the method uses the same type
// arguments in every branch. Base<string> and Base<number> can share
// fit(width: number), but read(): T depends on the selected branch.
func sharedMethod(branches []typeMember) bool {
	first := branches[0]
	method, ok := first.method.(*syntax.Method)
	if !ok || first.methodOwner == nil {
		return false
	}
	for _, branch := range branches[1:] {
		if branch.method != method {
			return false
		}
	}
	if len(first.methodOwner.TypeParameters) == 0 {
		return true
	}
	shared := true
	check := func(name string) (string, bool) {
		if argument, found := first.scope.typeParameter(name); found {
			for _, branch := range branches[1:] {
				if other, ok := branch.scope.typeParameter(name); !ok || other != argument {
					shared = false
				}
			}
		}
		return "", false
	}
	for _, parameter := range method.TypeParameters {
		rewriteTypeNames(typeName(parameter.Constraint, ""), check)
		rewriteTypeNames(typeName(parameter.DefaultType, ""), check)
	}
	for _, parameter := range method.Parameters {
		rewriteTypeNames(typeName(parameter.TypeAnnotation, ""), check)
	}
	rewriteTypeNames(typeName(method.ReturnType, ""), check)
	return shared
}

type typeMember struct {
	declaration     syntax.Node
	declarationPath string
	name            string
	scope           *scope
	method          syntax.Node
	methodOwner     *syntax.Class
	shape           *typeShape
	instance        *scope
	displayName     string
	projection      *projectedUnion
}

type typeField struct {
	name     string
	member   typeMember
	optional bool
	readonly bool
}

type typeShape struct {
	fields           []typeField
	projectionSource string
}

func (shape *typeShape) render(renderMember func(typeMember) string) string {
	if len(shape.fields) == 0 {
		return "{}"
	}
	fields := make([]string, len(shape.fields))
	for index, field := range shape.fields {
		name := field.name
		if strings.HasPrefix(name, "\"") {
			if key := propertyKey(name); typeIdentifier(key) && (key[0] < '0' || key[0] > '9') {
				name = key
			}
		}
		if field.optional {
			name += "?"
		}
		fields[index] = name + ": " + renderMember(field.member)
	}
	return "{ " + strings.Join(fields, ", ") + " }"
}

func (member typeMember) resolvedName(seen map[aliasReference]bool) string {
	if member.shape != nil {
		return member.shape.render(func(field typeMember) string { return field.resolvedName(seen) })
	}
	return member.scope.resolveAlias(member.name, seen)
}

func (r *Result) expressionMember(source syntax.Node, property string, s *scope, optional bool) (typeMember, bool) {
	member := r.expressionType(source, s)
	if member.scope == nil {
		return typeMember{}, false
	}
	if optional {
		member.name = assertedNonNullType(member.name)
	}
	if property == "call" {
		if signature, ok := callableValueSignature(member); ok {
			// A callable's type-only this parameter is erased. Its call
			// method accepts an explicit receiver before the value parameters.
			thisArg := &syntax.Parameter{Name: &syntax.Identifier{Name: "thisArg"}, TypeAnnotation: &syntax.Identifier{Name: "unknown"}}
			method := &syntax.FunctionValue{
				Parameters: append([]*syntax.Parameter{thisArg}, signature.parameters...),
				ReturnType: signature.returnType,
			}
			return typeMember{name: signature.returnType.Name, method: method, scope: member.scope}, true
		}
	}
	return member.at(strconv.Quote(property), make(map[aliasReference]bool))
}

func (r *Result) expressionType(source syntax.Node, s *scope) typeMember {
	if member := r.typeMembers[source]; member.scope != nil {
		return member
	}
	valueType := r.Types[source]
	if valueType == "any" || valueType == "" {
		return typeMember{}
	}
	if name, ok := source.(*syntax.Identifier); ok && valueType == "object" {
		return s.queryValueType(name.Name)
	}
	return typeMember{name: valueType, scope: s}
}

// An inline import is relative to the file which declared it. Distinct
// branches can re-export the same constructor through separate modules.
func sameImportedClass(left, right *scope, firstName, secondName string) bool {
	if (!strings.HasPrefix(firstName, "import(") && !typeIdentifier(firstName)) ||
		(!strings.HasPrefix(secondName, "import(") && !typeIdentifier(secondName)) {
		return false
	}
	first, _ := left.classType(firstName)
	if first == nil {
		return false
	}
	second, _ := right.classType(secondName)
	return first == second
}

func sharesDeclarationFile(left, right *scope) bool {
	if left == right {
		return true
	}
	path := left.filePath()
	return path != "" && path == right.filePath()
}

func (r *Result) expressionScope(source syntax.Node, fallback *scope) *scope {
	if member := r.typeMembers[source]; member.scope != nil {
		return member.scope
	}
	return fallback
}

// TextualType retains the declared name for navigation when the checker uses
// a structural representation, such as object for an interface.
func (r *Result) TextualType(source syntax.Node) string {
	if member := r.typeMembers[source]; member.name != "" {
		return member.name
	}
	return r.Types[source]
}

// MemberHoverType expands source object parameters within a callable label.
func (r *Result) MemberHoverType(member *syntax.Member) string {
	if name := r.typeMembers[member].displayName; name != "" {
		return name
	}
	label := r.Types[member]
	arrow := topLevelTypeIndex(label, " => ")
	if arrow < 0 || !strings.HasPrefix(label, "(") || !strings.HasSuffix(label[:arrow], ")") {
		if label == "object" || strings.Contains(label, "{") {
			if resolved := r.typeMembers[member]; resolved.scope != nil {
				label = renderHoverType(resolved, 0, 0)
			}
		}
		if syntax.IsOptionalChain(member) {
			return optionalTypeLabel(label)
		}
		return label
	}
	parameters := splitTypeList(label[1:arrow-1], ',')
	expanded := false
	for index, parameter := range parameters {
		colon := topLevelTypeIndex(parameter, ":")
		if colon < 0 {
			continue
		}
		shape, object := objectShape(strings.TrimSpace(parameter[colon+1:]), nil)
		if !object || len(shape.fields) == 0 {
			continue
		}
		var text strings.Builder
		text.WriteString(parameter[:colon] + ": {\n")
		for _, field := range shape.fields {
			text.WriteString("  ")
			if field.readonly {
				text.WriteString("readonly ")
			}
			text.WriteString(field.name)
			if field.optional {
				text.WriteByte('?')
			}
			text.WriteString(":" + field.member.name + ";\n")
		}
		text.WriteByte('}')
		parameters[index] = text.String()
		expanded = true
	}
	if !expanded {
		return label
	}
	return "(" + strings.Join(parameters, ", ") + ")" + label[arrow:]
}

// MemberSource returns the file and declaration behind a resolved member.
func (r *Result) MemberSource(node *syntax.Member) (string, syntax.Node) {
	return r.typeMembers[node].source()
}

func (member typeMember) source() (string, syntax.Node) {
	if member.declarationPath != "" {
		return member.declarationPath, member.declaration
	}
	return member.scope.filePath(), member.declaration
}

func (member typeMember) at(index string, seen map[aliasReference]bool) (typeMember, bool) {
	if member.shape != nil {
		return member.shape.at(index)
	}
	member.name = unparenthesizedType(member.name)
	if argument, exists := member.scope.typeParameter(member.name); exists {
		return argument.at(index, seen)
	}
	if parameter, origin := member.scope.lexicalTypeParameter(member.name); parameter != nil && parameter.Constraint != nil {
		reference := aliasReference{definition: parameter}
		if reference.active(seen) {
			return typeMember{}, false
		}
		seen[reference] = true
		defer delete(seen, reference)
		return (typeMember{name: parameter.Constraint.Name, scope: origin}).at(index, seen)
	}
	if reference, query := strings.CutPrefix(member.name, "typeof "); query {
		if module, members, inline := inlineImportType(reference); inline && len(members) == 0 {
			value := member.scope.importedQueryValue(member.scope.typeModule(module), propertyKey(index))
			if value.scope != nil {
				return value, true
			}
		}
		// Project static members in the declaring module. Keep typeof
		// intact elsewhere so constructor calls retain their signatures.
		if class, _ := member.scope.classType(reference); class != nil {
			return (typeMember{name: reference, scope: member.scope}).classProjection(reference, index, seen)
		}
		if resolved, exists := member.scope.queriedType(reference, seen); exists {
			return resolved.at(index, seen)
		}
	}
	if projection, exists := member.scope.indexedTypeMember(member.name, seen); exists {
		return projection.at(index, seen)
	}
	// An alias is specialized below, where its target is also checked for
	// unions. Walking the alias chain here would specialize it twice.
	var branches []typeMember
	if member.projection != nil || topLevelTypeIndex(member.name, "|") >= 0 {
		branches = member.unionAlternatives(seen)
	}
	if len(branches) > 1 {
		var names []string
		var projected []typeMember
		var locationPath string
		var location syntax.Node
		var origin *scope
		sameOrigin := true
		for _, branch := range branches {
			result, found := branch.at(index, seen)
			if !found {
				return typeMember{}, false
			}
			if location == nil {
				locationPath, location = result.source()
			}
			projected = append(projected, result)
			name := result.resolvedName(seen)
			if len(names) == 0 {
				origin = result.scope
			} else if sameOrigin && !sharesDeclarationFile(origin, result.scope) {
				if len(names) == 1 && sameImportedClass(origin, result.scope, names[0], name) {
					continue
				}
				sameOrigin = false
			}
			if !slices.Contains(names, name) {
				names = append(names, name)
			}
		}
		if sharedMethod(projected) {
			return projected[0], true
		}
		var projection *projectedUnion
		name := strings.Join(names, " | ")
		if !sameOrigin || origin == nil {
			origin = member.scope
			projection = &projectedUnion{name: name, branches: projected}
		}
		return typeMember{
			name: name, scope: origin, projection: projection,
			declarationPath: locationPath, declaration: location,
		}, true
	}
	if branch, ok := member.literalBranch(seen); ok {
		return branch.at(index, seen)
	}
	if parts := splitTypeList(unparenthesizedType(member.name), '&'); len(parts) > 1 {
		for _, part := range parts {
			if result, exists := (typeMember{name: part, scope: member.scope}).at(index, seen); exists {
				return result, true
			}
		}
		return typeMember{}, false
	}
	if shape, mapped := member.scope.mappedShapeAt(member.name, index, seen); mapped {
		return shape.at(index)
	}
	if record, known := recordTypeOf(member); known {
		if record.open {
			if _, err := strconv.Unquote(index); index == "string" || err == nil {
				return record.value, true
			}
		} else if slices.Contains(record.keys, propertyKey(index)) {
			return record.value, true
		}
	}
	if text, exists := indexedMember(member.name, index); exists {
		return typeMember{name: text, scope: member.scope}, true
	}
	base, args := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, exists := owner.aliasAt(base)
		if !exists {
			continue
		}
		origin, valid := alias.specialize(member.scope, args, seen)
		if !valid {
			continue
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			return typeMember{}, false
		}
		seen[reference] = true
		defer delete(seen, reference)
		if alias.object != nil {
			if field, found := alias.interfaceMember(index, origin, seen); found {
				return field, true
			}
			break
		}
		field, found := (typeMember{name: alias.target, scope: origin}).at(index, seen)
		if found && field.declaration == nil {
			field.declarationPath, field.declaration = alias.objectPropertySource(propertyKey(index))
		}
		return field, found
	}
	if projected, found := member.classProjection(base, index, seen); found {
		return projected, true
	}
	if normalized := member.scope.resolveAlias(member.name, seen); normalized != member.name {
		// This is a last-chance lookup after projecting the declaration.
		// Re-parsing an expanded recursive conditional can grow exponentially.
		if len(normalized) > maxAliasKeyLength && len(normalized) > len(member.name) {
			return typeMember{}, false
		}
		// Allow one pass of argument normalization for utilities such as
		// Record<Key, Value>. An unresolved parameter must not repeatedly
		// expand its own arguments in the same scope.
		if target, _ := typeReference(normalized); target == base {
			ref := aliasReference{arguments: base}
			if ref.active(seen) {
				return typeMember{}, false
			}
			seen[ref] = true
			defer delete(seen, ref)
		}
		return (typeMember{name: normalized, scope: member.scope}).at(index, seen)
	}
	return typeMember{}, false
}

func (shape *typeShape) at(index string) (typeMember, bool) {
	if field, found := shape.field(index); found {
		return field.readType(), true
	}
	if _, err := strconv.Unquote(index); index == "string" || err == nil {
		if field, found := shape.field("[string]"); found {
			return field.readType(), true
		}
	}
	return typeMember{}, false
}

func (shape *typeShape) field(index string) (typeField, bool) {
	key := propertyKey(index)
	for i := len(shape.fields) - 1; i >= 0; i-- {
		field := shape.fields[i]
		if propertyKey(field.name) == key {
			return field, true
		}
	}
	return typeField{}, false
}

func (field typeField) readType() typeMember {
	member := field.member
	if field.optional {
		member.name += " | undefined"
	}
	return member
}

func (alias typeAlias) interfaceMember(index string, origin *scope, seen map[aliasReference]bool) (typeMember, bool) {
	name := propertyKey(index)
	for _, child := range alias.object.Members {
		if field, declared := interfaceField(child, origin); declared && propertyKey(field.name) == name {
			return field.readType(), true
		}
	}
	for _, parent := range alias.object.ExtendsTypes {
		if result, exists := (typeMember{name: parent.Name, scope: origin.ambientDeclarationScope(parent)}).at(index, seen); exists {
			return result, true
		}
	}
	return typeMember{}, false
}

func interfaceField(child syntax.Node, origin *scope) (typeField, bool) {
	origin = origin.ambientDeclarationScope(child)
	switch property := child.(type) {
	case *syntax.InterfaceProperty:
		return typeField{
			name: property.Name.Name, optional: property.Optional,
			member: typeMember{declaration: property.Name, name: property.TypeAnnotation.Name, scope: origin},
		}, true
	case *syntax.InterfaceMethod:
		if !property.Computed {
			member := typeMember{declaration: property.Name, scope: origin}
			switch property.Accessor {
			case "get":
				member.name = typeName(property.ReturnType, "unknown")
			case "set":
				member.name = "unknown"
				if len(property.Parameters) > 0 {
					member.name = typeName(property.Parameters[0].TypeAnnotation, "unknown")
				}
			default:
				member.name, member.method = "function", property
			}
			return typeField{name: property.Name.Name, optional: property.Optional, member: member}, true
		}
	}
	return typeField{}, false
}

func indexedType(name string) (string, []string) {
	if !strings.HasSuffix(name, "]") {
		return name, nil
	}
	// A trailing index in a conditional, function result or union only
	// belongs to its final operand. Specializing the whole expression as
	// the receiver here can recursively expand unrelated generic defaults.
	var locations []int
	walkTopLevelType(name, func(index int, ch rune) bool {
		switch ch {
		case '?', ':', '|', '&', '=':
			locations = nil
			return false
		case '[':
			if index > 0 {
				locations = append(locations, index)
			}
		}
		return true
	})
	if len(locations) == 0 {
		return name, nil
	}
	base := name[:locations[0]]
	locations = append(locations, len(name))
	var indexes []string
	for i, start := range locations[:len(locations)-1] {
		end := locations[i+1]
		if end-start <= 2 || name[end-1] != ']' {
			return name, nil
		}
		indexes = append(indexes, name[start+1:end-1])
	}
	return base, indexes
}

func (s *scope) indexedTypeMember(name string, seen map[aliasReference]bool) (typeMember, bool) {
	return s.projectIndexedType(name, seen, nil)
}

func (s *scope) projectIndexedType(name string, seen map[aliasReference]bool, missing func(typeMember, string)) (typeMember, bool) {
	source, indexes := indexedType(name)
	if len(indexes) == 0 {
		return typeMember{}, false
	}
	member := typeMember{name: source, scope: s}
	for _, index := range indexes {
		var exists bool
		member, exists = member.indexedBy(s.resolveAlias(index, seen), seen, missing)
		if !exists {
			return typeMember{}, false
		}
	}
	return member, true
}

func (member typeMember) indexedBy(index string, seen map[aliasReference]bool, missing func(typeMember, string)) (typeMember, bool) {
	if index == "never" {
		return typeMember{name: "never", scope: member.scope}, true
	}
	keys := splitTypeList(index, '|')
	if len(keys) == 1 {
		value, found := member.at(keys[0], seen)
		if !found && missing != nil {
			missing(member, keys[0])
		}
		return value, found
	}
	names := make([]string, 0, len(keys))
	for _, key := range keys {
		value, found := member.at(key, seen)
		if !found {
			if missing != nil {
				missing(member, key)
			}
			continue
		}
		names = append(names, value.resolvedName(seen))
	}
	if len(names) != len(keys) {
		return typeMember{}, false
	}
	return typeMember{name: joinedTypeUnion(names), scope: member.scope}, true
}

func indexedMember(source, index string) (string, bool) {
	if element, _, array := arrayType(source); array {
		if index == `"length"` {
			return "number", true
		}
		if _, err := strconv.Atoi(index); index == "number" || err == nil {
			return element, true
		}
	}
	if elements, tuple := tupleElements(source); tuple {
		if index == `"length"` {
			for _, element := range elements {
				if strings.HasPrefix(element, "...") {
					return "number", true
				}
			}
			return strconv.Itoa(len(elements)), true
		}
		if index == "number" && len(elements) > 0 {
			for i, element := range elements {
				if rest, variadic := strings.CutPrefix(element, "..."); variadic {
					if item, _, array := arrayType(rest); array {
						elements[i] = item
					}
				}
			}
			return joinedTypeUnion(elements), true
		}
		if position, err := strconv.Atoi(propertyKey(index)); err == nil && position >= 0 && position < len(elements) {
			return elements[position], true
		}
	}
	fields, _ := objectTypeFields(source)
	member, exists := fields[propertyKey(index)]
	return member, exists
}

func propertyKey(text string) string {
	if key, err := strconv.Unquote(text); err == nil {
		return key
	}
	return text
}

func objectShape(name string, origin *scope) (*typeShape, bool) {
	if !strings.HasPrefix(name, "{") || !strings.HasSuffix(name, "}") || topLevelTypeIndex(name[1:], "}") != len(name)-2 {
		return nil, false
	}
	shape := &typeShape{}
	var entries []string
	for _, field := range splitTypeList(name[1:len(name)-1], ',') {
		entries = append(entries, splitTypeList(field, ';')...)
	}
	for _, field := range entries {
		if field == "" {
			continue
		}
		separator := topLevelTypeIndex(field, ":")
		if separator < 0 {
			return nil, false
		}
		key, readonly := strings.CutPrefix(field[:separator], "readonly ")
		key = strings.TrimSpace(key)
		key, optional := strings.CutSuffix(key, "?")
		value := strings.TrimSpace(field[separator+1:])
		if open := topLevelTypeIndex(key, "("); open > 0 && strings.HasSuffix(key, ")") {
			value = key[open:] + " => " + value
			key, optional = strings.CutSuffix(key[:open], "?")
		}
		shape.fields = append(shape.fields, typeField{
			name: key, member: typeMember{name: value, scope: origin}, optional: optional, readonly: readonly,
		})
	}
	return shape, true
}

func objectTypeFields(name string) (map[string]string, bool) {
	shape, valid := objectShape(name, nil)
	if !valid {
		return nil, false
	}
	fields := make(map[string]string, len(shape.fields))
	for _, field := range shape.fields {
		value := field.member.name
		if field.optional {
			value += " | undefined"
		}
		fields[propertyKey(field.name)] = value
	}
	return fields, true
}

func topLevelTypeIndex(text, delimiter string) int {
	if !strings.Contains(text, delimiter) {
		return -1
	}
	result := -1
	walkTopLevelType(text, func(index int, _ rune) bool {
		if strings.HasPrefix(text[index:], delimiter) {
			result = index
			return false
		}
		return true
	})
	return result
}

func conditionalParts(name string) (left, constraint, positive, negative string, ok bool) {
	start := topLevelTypeIndex(name, " extends ")
	if start < 0 {
		return "", "", "", "", false
	}
	left, remaining := name[:start], name[start+len(" extends "):]
	question := topLevelTypeIndex(remaining, " ? ")
	if question < 0 {
		return "", "", "", "", false
	}
	constraint, branches := remaining[:question], remaining[question+len(" ? "):]
	depth, separator := 0, -1
	walkTopLevelType(branches, func(index int, _ rune) bool {
		switch {
		case strings.HasPrefix(branches[index:], " ? "):
			depth++
		case strings.HasPrefix(branches[index:], " : "):
			if depth == 0 {
				separator = index
				return false
			}
			depth--
		}
		return true
	})
	if separator < 0 {
		return "", "", "", "", false
	}
	positive, negative = branches[:separator], branches[separator+len(" : "):]
	return left, constraint, positive, negative, true
}

// Select a concrete discriminant without rendering the chosen branch into
// a different scope. Nested indexes must still see the original arguments.
func (member typeMember) literalBranch(seen map[aliasReference]bool) (typeMember, bool) {
	if !strings.Contains(member.name, " extends ") {
		return member, false
	}
	left, target, yes, no, ok := conditionalParts(member.name)
	if !ok {
		return member, false
	}
	// A boolean callback without a type predicate follows the negative
	// branch of a predicate test. Preserve the receiver's declaration scope.
	if _, result, callable := functionTypeParts(target); callable && predicateResult(result) != "" {
		if argument, bound := member.scope.typeParameter(left); bound {
			if _, actual, known := functionTypeParts(argument.name); known && actual == "boolean" {
				member.name = no
				return member, true
			}
		}
	}
	_, literalTarget := literalPrimitive(target)
	if !literalTarget && !strings.HasPrefix(target, "keyof ") {
		return member, false
	}
	argument, bound := member.scope.typeParameter(left)
	if !bound {
		return member, false
	}
	actual := argument.resolvedName(seen)
	if _, literal := literalPrimitive(actual); !literal {
		return member, false
	}
	matches := actual == target
	if !literalTarget {
		var known bool
		matches, known = member.scope.extendsType(argument, member.scope.conditionalConstraint(target, seen), seen, make(map[typeComparison]bool))
		if !known {
			return member, false
		}
	}
	member.name = no
	if matches {
		member.name = yes
	}
	return member, true
}

func (s *scope) conditionalType(name string, seen map[aliasReference]bool) (string, bool) {
	left, constraint, positive, negative, ok := conditionalParts(name)
	if !ok {
		return name, false
	}
	if left == "typeof globalThis" && s.hasMissingGlobalField(constraint) {
		return s.resolveAlias(negative, seen), true
	}
	source := s.scopedArgument(left, seen)
	if _, named := s.typeParameter(left); named {
		if branches := source.unionAlternatives(seen); len(branches) > 1 {
			var names []string
			for _, member := range branches {
				local := s.child()
				local.arguments = map[string]typeMember{left: member}
				result, _ := local.conditionalType(name, seen)
				if result != "never" && !slices.Contains(names, result) {
					names = append(names, result)
				}
			}
			if len(names) == 0 {
				return "never", true
			}
			return strings.Join(names, " | "), true
		}
	}
	if variable, inferred := strings.CutPrefix(constraint, "(infer "); inferred {
		if variable, array := strings.CutSuffix(variable, ")[]"); array && typeIdentifier(variable) {
			if element, _, array := arrayType(source.resolvedName(seen)); array {
				return s.resolveAlias(substituteTypeNames(positive, map[string]string{variable: element}), seen), true
			}
			return s.resolveAlias(negative, seen), true
		}
	}
	if strings.HasPrefix(constraint, "`") {
		if value, literal := strconv.Unquote(source.resolvedName(seen)); literal == nil {
			if bindings := s.templateInference(value, constraint, seen); bindings != nil {
				return s.resolveAlias(substituteTypeNames(positive, bindings), seen), true
			}
			return s.resolveAlias(negative, seen), true
		}
	}
	if strings.Contains(constraint, "infer ") {
		if variable, bound, value, ok := s.inferBinding(source, constraint, seen); ok {
			if bound != "" {
				matches, known := s.extendsType(value, s.conditionalConstraint(bound, seen), seen, make(map[typeComparison]bool))
				if !known {
					return s.substituteArguments(name, seen), true
				}
				if !matches {
					return s.resolveAlias(negative, seen), true
				}
			}
			origin := s.child()
			origin.arguments = map[string]typeMember{variable: value}
			return origin.resolveAlias(positive, seen), true
		}
		if bindings := conditionalInference(source.resolvedName(seen), constraint); len(bindings) > 0 {
			return s.resolveAlias(substituteTypeNames(positive, bindings), seen), true
		}
	}
	if matches, known := s.extendsType(source, s.conditionalConstraint(constraint, seen), seen, make(map[typeComparison]bool)); known {
		if matches {
			return s.resolveAlias(positive, seen), true
		}
		return s.resolveAlias(negative, seen), true
	}
	return s.substituteArguments(name, seen), true
}

// Read only the requested property for a structural infer pattern. Expanding
// a mapped source here can revisit every sibling key.
func (s *scope) inferBinding(source typeMember, constraint string, seen map[aliasReference]bool) (string, string, typeMember, bool) {
	pattern := constraint
	var key string
	if shape, ok := objectShape(constraint, s); ok && len(shape.fields) == 1 && !shape.fields[0].optional {
		field := shape.fields[0]
		key, pattern = strconv.Quote(propertyKey(field.name)), field.member.name
	}
	inference, ok := strings.CutPrefix(pattern, "infer ")
	variable, bound, _ := strings.Cut(inference, " extends ")
	if !ok || !typeIdentifier(variable) {
		return "", "", typeMember{}, false
	}
	if key != "" {
		source, ok = source.at(key, seen)
	}
	return variable, bound, source, ok
}

func (s *scope) hasMissingGlobalField(constraint string) bool {
	shape, known := objectShape(constraint, s)
	if !known {
		return false
	}
	globals := s
	for owner := s; owner != nil; owner = owner.parent {
		if owner.sourceProgram != nil {
			globals = owner.parent
			break
		}
	}
	for _, field := range shape.fields {
		name := propertyKey(field.name)
		if !field.optional && typeIdentifier(name) && (globals == nil || globals.lookup(name) == nil) {
			return true
		}
	}
	return false
}

func (s *scope) conditionalConstraint(name string, seen map[aliasReference]bool) string {
	resolved := s.resolveAlias(name, seen)
	if resolved == "object" && name != "object" {
		if shape, known := (typeMember{name: name, scope: s}).record(seen); known {
			return (typeMember{shape: shape, scope: s}).resolvedName(seen)
		}
	}
	return resolved
}

// conditionalInference extracts simple bindings from named wrappers and unconstrained function signatures.
func conditionalInference(source, constraint string) map[string]string {
	sourceName, sourceArgs := typeReference(source)
	constraintName, constraintArgs := typeReference(constraint)
	if len(constraintArgs) > 0 && sourceName == constraintName && len(sourceArgs) == len(constraintArgs) {
		bindings := make(map[string]string)
		for i, expected := range constraintArgs {
			if name, ok := strings.CutPrefix(expected, "infer "); ok && typeIdentifier(name) {
				if prior, bound := bindings[name]; bound && prior != sourceArgs[i] {
					return nil
				}
				bindings[name] = sourceArgs[i]
			} else if expected != sourceArgs[i] {
				return nil
			}
		}
		return bindings
	}
	arrow := topLevelTypeIndex(constraint, " => ")
	if arrow < 0 {
		return nil
	}
	parameters := constraint[:arrow]
	if !strings.HasPrefix(parameters, "(...") {
		return nil
	}
	_, parameterType, annotated := strings.Cut(parameters, ":")
	parameterType = strings.TrimSpace(strings.TrimSuffix(parameterType, ")"))
	result := topLevelTypeIndex(source, " => ")
	if !annotated || result < 0 {
		return nil
	}
	if name, inferred := strings.CutPrefix(parameterType, "infer "); inferred && typeIdentifier(name) {
		if args := source[:result]; strings.HasPrefix(args, "(") && strings.HasSuffix(args, ")") {
			return map[string]string{name: "[" + args[1:len(args)-1] + "]"}
		}
	}
	if name, inferred := strings.CutPrefix(constraint[arrow+4:], "infer "); inferred && typeIdentifier(name) &&
		(parameterType == "any" || parameterType == "any[]") {
		return map[string]string{name: source[result+4:]}
	}
	return nil
}

type typeComparison struct {
	source typeMember
	target string
}

func (s *scope) extendsType(source typeMember, target string, seen map[aliasReference]bool, active map[typeComparison]bool) (bool, bool) {
	if target == "any" || target == "unknown" || source.name == target && (source.scope == s || primitiveType(target) != "") {
		return true, true
	}
	if fields, shape := objectTypeFields(target); shape {
		comparison := typeComparison{source, target}
		if active[comparison] {
			return true, true
		}
		active[comparison] = true
		defer delete(active, comparison)
		allKnown := true
		for key, expected := range fields {
			actual, exists := source.at(strconv.Quote(key), seen)
			if !exists {
				return false, source.knownStructure(seen) || primitiveType(source.resolvedName(seen)) != ""
			}
			matches, known := s.extendsType(actual, s.resolveAlias(expected, seen), seen, active)
			if !matches && known {
				return false, true
			}
			allKnown = allKnown && known
		}
		return allKnown, allKnown
	}
	// A conditional can constrain a generic base class through a
	// structurally narrower configuration. Project an inherited argument
	// in the scope that supplied it before comparing its fields.
	if base, args := typeReference(target); slices.ContainsFunc(args, func(arg string) bool { return strings.HasPrefix(arg, "{") }) {
		if class, origin := s.classType(base); class != nil && len(args) <= len(class.TypeParameters) {
			instance := source.comparisonType()
			name, _ := typeReference(instance.name)
			if concrete, declared := instance.scope.classType(name); concrete != nil && classExtends(concrete, declared, class) {
				comparison := typeComparison{source, target}
				if active[comparison] {
					return true, true
				}
				active[comparison] = true
				defer delete(active, comparison)
				specialized := classInstanceScope(instance, class, origin)
				known := true
				for i, expected := range args {
					actual, bound := specialized.typeParameter(class.TypeParameters[i].Name.Name)
					if !bound {
						return false, false
					}
					matches, valid := s.extendsType(actual, expected, seen, active)
					if valid && !matches {
						return false, true
					}
					known = known && valid
				}
				return known, known
			}
		}
	}
	normalized := source.resolvedName(seen)
	if normalized == target && (source.scope == s || primitiveType(target) != "") {
		return true, true
	}
	if choices := splitTypeList(normalized, '|'); len(choices) > 1 {
		for _, choice := range choices {
			matches, known := s.extendsType(typeMember{name: choice, scope: source.scope}, target, seen, active)
			if !matches || !known {
				return matches, known
			}
		}
		return true, true
	}
	if choices := splitTypeList(target, '|'); len(choices) > 1 {
		known := true
		for _, choice := range choices {
			matches, comparable := s.extendsType(source, choice, seen, active)
			if matches && comparable {
				return true, true
			}
			known = known && comparable
		}
		return false, known
	}
	if from, to := primitiveType(normalized), primitiveType(target); from != "" && to != "" {
		_, targetLiteral := literalPrimitive(target)
		return !targetLiteral && assignable(from, to), true
	}
	return false, false
}

func (member typeMember) knownStructure(seen map[aliasReference]bool) bool {
	if member.shape != nil {
		return true
	}
	if argument, exists := member.scope.typeParameter(member.name); exists {
		return argument.knownStructure(seen)
	}
	if _, shape := objectTypeFields(member.name); shape {
		return true
	}
	base, _ := typeReference(member.name)
	for current := member.scope; current != nil; current = current.parent {
		if alias, exists := current.aliasAt(base); exists {
			if alias.object != nil {
				return true
			}
			break
		}
	}
	if _, known := member.record(seen); known {
		return true
	}
	_, shape := objectTypeFields(member.scope.resolveAlias(member.name, seen))
	return shape
}

func primitiveType(name string) string {
	switch name {
	case "int", "number", "long", "bigint", "string", "boolean", "void", "null", "undefined", "unknown", "never":
		return name
	}
	value, _ := literalPrimitive(name)
	return value
}

func literalPrimitive(name string) (string, bool) {
	if _, err := strconv.Unquote(name); err == nil {
		return "string", true
	}
	if name == "true" || name == "false" {
		return "boolean", true
	}
	if _, err := strconv.ParseFloat(name, 64); err == nil {
		return "number", true
	}
	return "", false
}
