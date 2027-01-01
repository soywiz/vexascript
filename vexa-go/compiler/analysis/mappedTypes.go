package analysis

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func unparenthesizedType(name string) string {
	for strings.HasPrefix(name, "(") && strings.HasSuffix(name, ")") && topLevelTypeIndex(name[1:], ")") == len(name)-2 {
		name = strings.TrimSpace(name[1 : len(name)-1])
	}
	return name
}

func (shape *typeShape) propertyKeys() []string {
	keys := make([]string, len(shape.fields))
	for i, field := range shape.fields {
		if field.name == "[string]" {
			keys[i] = "string"
		} else {
			keys[i] = strconv.Quote(propertyKey(field.name))
		}
	}
	return keys
}

func (shape *typeShape) keys() string {
	keys := shape.propertyKeys()
	if len(keys) == 0 {
		return "never"
	}
	slices.Sort(keys)
	return strings.Join(slices.Compact(keys), " | ")
}

type recordMode uint8

const (
	plainRecord recordMode = iota
	recordWithStringIndex
	recordForCompletion
)

func (member typeMember) record(seen map[aliasReference]bool) (*typeShape, bool) {
	return member.recordShape(seen, plainRecord)
}

func (member typeMember) recordShape(seen map[aliasReference]bool, mode recordMode) (*typeShape, bool) {
	if member.shape != nil {
		return member.shape, true
	}
	member.name = unparenthesizedType(member.name)
	if argument := member.scope.scopedArgument(member.name, seen); argument != member {
		return argument.recordShape(seen, mode)
	}
	if branch, ok := member.projectedBranch(seen); ok {
		return branch.recordShape(seen, mode)
	}
	if parts := splitTypeList(member.name, '&'); len(parts) > 1 {
		shape := &typeShape{}
		for _, part := range parts {
			partType := member.scope.scopedArgument(part, seen)
			if partType.name == "object" && partType.shape == nil {
				continue
			}
			fields, known := partType.recordShape(seen, mode)
			if !known && mode == recordForCompletion {
				continue
			}
			if !known {
				return nil, false
			}
			shape.fields = append(shape.fields, fields.fields...)
		}
		return shape, true
	}
	if record, known := recordTypeOf(member); known {
		shape := &typeShape{}
		if record.open && mode == recordWithStringIndex {
			shape.fields = append(shape.fields, typeField{name: "[string]", member: record.value})
			return shape, true
		}
		if !record.open {
			for _, key := range record.keys {
				shape.fields = append(shape.fields, typeField{name: key, member: record.value})
			}
			return shape, true
		}
	}
	if shape, known := member.scope.mappedShape(member.name, seen); known {
		return shape, true
	}
	if shape, known := objectShape(member.name, member.scope); known {
		for _, field := range shape.fields {
			if strings.HasPrefix(field.name, "[") {
				return nil, false
			}
		}
		return shape, true
	}
	base, args := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, known := owner.aliasAt(base)
		if !known {
			continue
		}
		origin, valid := alias.specialize(member.scope, args, seen)
		if !valid {
			continue
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			return nil, false
		}
		seen[reference] = true
		defer delete(seen, reference)
		if alias.object != nil {
			return interfaceShape(alias.object, origin, seen, mode)
		}
		return (typeMember{name: alias.target, scope: origin}).recordShape(seen, mode)
	}
	return nil, false
}

func interfaceShape(declaration *syntax.Interface, origin *scope, seen map[aliasReference]bool, mode recordMode) (*typeShape, bool) {
	shape := &typeShape{}
	for _, parent := range declaration.ExtendsTypes {
		fields, known := (typeMember{name: parent.Name, scope: origin.ambientDeclarationScope(parent)}).recordShape(seen, mode)
		if !known && mode == recordForCompletion {
			continue
		}
		if !known {
			return nil, false
		}
		shape.fields = append(shape.fields, fields.fields...)
	}
	// The checker searches records from the end. Completion lists instead
	// visit local members first, then bases in declaration order.
	var inherited []typeField
	if mode == recordForCompletion && len(shape.fields) > 0 {
		inherited = shape.fields
		shape.fields = make([]typeField, 0, len(inherited)+len(declaration.Members))
	}
	for _, child := range declaration.Members {
		// A setter may accept more types than its getter returns. Read
		// the getter regardless of the declaration order of the pair.
		if setter, ok := child.(*syntax.InterfaceMethod); ok && setter.Accessor == "set" &&
			slices.ContainsFunc(declaration.Members, func(node syntax.Node) bool {
				getter, ok := node.(*syntax.InterfaceMethod)
				return ok && getter.Accessor == "get" && getter.Name.Name == setter.Name.Name
			}) {
			continue
		}
		if field, declared := interfaceField(child, declaration, origin); declared {
			if strings.HasPrefix(field.name, "[") {
				if mode != recordWithStringIndex {
					return nil, false
				}
				if field.name != "[string]" {
					continue
				}
			}
			shape.fields = append(shape.fields, field)
		}
	}
	shape.fields = append(shape.fields, inherited...)
	return shape, true
}

func literalMappedKey(key string) bool {
	if _, quoted := strconv.Unquote(key); quoted == nil {
		return true
	}
	_, numeric := strconv.ParseFloat(key, 64)
	return numeric == nil
}

func (s *scope) mappedLiteralKeys(domain string) []string {
	binding := s.lookup(domain)
	if binding != nil {
		if enumeration, known := binding.Declaration.(*syntax.Enum); known {
			result := Result{Enums: map[string]*syntax.Enum{domain: enumeration}}
			keys := make([]string, 0, len(enumeration.Members))
			for index := range enumeration.Members {
				value := result.enumConstant(enumeration, index)
				if !value.constant {
					return []string{domain}
				}
				keys = append(keys, strconv.FormatFloat(value.value, 'f', -1, 64))
			}
			return keys
		}
	}
	return splitTypeList(domain, '|')
}

// Index a discriminated constructor union once. Evaluating Extract separately
// for every key would revisit all constructors for each mapped property.
func (s *scope) mappedConstructorInstances(value, parameter string, seen map[aliasReference]bool) map[string]typeMember {
	if !strings.HasPrefix(value, "InstanceType<") {
		return nil
	}
	utility, args := typeReference(value)
	if utility != "InstanceType" || len(args) != 1 {
		return nil
	}
	filter, args := typeReference(args[0])
	if filter != "Extract" || len(args) != 2 {
		return nil
	}
	var path []string
	for pattern := args[1]; pattern != parameter; {
		shape, ok := objectShape(pattern, s)
		if !ok || len(shape.fields) != 1 || shape.fields[0].optional {
			return nil
		}
		field := shape.fields[0]
		path = append(path, strconv.Quote(propertyKey(field.name)))
		pattern = field.member.name
	}
	if len(path) == 0 {
		return nil
	}
	instances := make(map[string]typeMember)
	for _, branch := range s.scopedArgument(args[0], seen).unionAlternatives(seen) {
		name, query := strings.CutPrefix(branch.name, "typeof ")
		if !query {
			return nil
		}
		class, origin := branch.scope.classType(name)
		if class == nil {
			return nil
		}
		field, _ := declaredClassMember(class, origin, propertyKey(path[0]))
		if property, ok := field.(*syntax.Field); !ok || !property.Static {
			return nil
		}
		instance := typeMember{name: name, scope: branch.scope}
		tag := instance
		for _, part := range path {
			var ok bool
			tag, ok = tag.at(part, seen)
			if !ok {
				return nil
			}
		}
		key := tag.resolvedName(seen)
		if !literalMappedKey(key) {
			return nil
		}
		if previous, found := instances[key]; found {
			if previous.scope != instance.scope {
				return nil
			}
			instance.name = previous.name + " | " + instance.name
		}
		instances[key] = instance
	}
	return instances
}

func (s *scope) mappedShape(name string, seen map[aliasReference]bool) (*typeShape, bool) {
	return s.mappedShapeAt(name, "", seen)
}

// An indexed access needs only the matching field. A remapping may send
// several keys to the same field, so keep evaluating that entire domain.
func (s *scope) mappedShapeAt(name, index string, seen map[aliasReference]bool) (*typeShape, bool) {
	if !strings.HasPrefix(name, "{") || !strings.HasSuffix(name, "}") {
		return nil, false
	}
	body := strings.TrimSpace(name[1 : len(name)-1])
	readonly := strings.HasPrefix(body, "readonly ") || strings.HasPrefix(body, "+readonly ")
	removeReadonly := strings.HasPrefix(body, "-readonly ")
	for _, modifier := range []string{"-readonly ", "+readonly ", "readonly "} {
		body = strings.TrimPrefix(body, modifier)
	}
	header, bracket := strings.CutPrefix(body, "[")
	if !bracket {
		return nil, false
	}
	end := topLevelTypeIndex(header, "]")
	if end < 0 {
		return nil, false
	}
	parameter, domain, mapped := strings.Cut(header[:end], " in ")
	if !mapped || !typeIdentifier(parameter) {
		return nil, false
	}
	remapping := ""
	if split := topLevelTypeIndex(domain, " as "); split >= 0 {
		remapping, domain = domain[split+len(" as "):], domain[:split]
	}
	modifier, value, annotated := strings.Cut(header[end+1:], ":")
	if !annotated || modifier != "" && modifier != "?" && modifier != "-?" && modifier != "+?" {
		return nil, false
	}
	value = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(value), ","))
	shape := &typeShape{}
	var sourceShape *typeShape
	source, homomorphic := strings.CutPrefix(domain, "keyof ")
	var stringKeys bool
	if homomorphic {
		source, stringKeys = strings.CutSuffix(source, " & string")
		if remapping == "" && modifier == "" && value == source+"["+parameter+"]" {
			shape.projectionSource = source
			// Project an identity mapping directly before enumerating its keys.
			if index != "" && typeIdentifier(source) && !stringKeys {
				original, found := (typeMember{name: source, scope: s}).at(index, seen)
				if found {
					shape.fields = []typeField{{name: propertyKey(index), member: original, readonly: readonly}}
					return shape, true
				}
			}
		}
		sourceShape, _ = (typeMember{name: source, scope: s}).record(seen)
	}
	var keys []string
	if sourceShape != nil {
		// Mapping an object preserves declaration order. Only the textual
		// union produced by keyof needs canonical sorting.
		used := make(map[string]bool)
		for _, key := range sourceShape.propertyKeys() {
			if stringKeys && !strings.HasPrefix(key, "\"") {
				continue
			}
			if !used[key] {
				keys = append(keys, key)
				used[key] = true
			}
		}
	} else {
		domain := s.resolveAlias(domain, seen)
		if domain == "never" {
			return shape, true
		}
		keys = s.mappedLiteralKeys(domain)
	}
	if len(keys) == 1 && keys[0] == "string" && remapping == "" && modifier == "" {
		origin := s.child()
		origin.arguments = map[string]typeMember{parameter: {name: "string", scope: s}}
		shape.fields = append(shape.fields, typeField{
			name: "[string]", member: typeMember{name: value, scope: origin}, readonly: readonly,
		})
		return shape, true
	}
	instances := s.mappedConstructorInstances(value, parameter, seen)
	indexedSource, indices := indexedType(value)
	directIndex := len(indices) == 1 && indices[0] == parameter
	// A restricted key parameter (K extends keyof T) selects a subset
	// of T. Keep its field modifiers without adding unselected keys.
	if directIndex && !homomorphic {
		if keys, _ := s.lexicalTypeParameter(domain); keys != nil && keys.Constraint != nil && keys.Constraint.Name == "keyof "+indexedSource {
			sourceShape, _ = (typeMember{name: indexedSource, scope: s}).record(seen)
		}
	}
	// A conditional filter either retains the original key or drops it.
	// Only a genuine rename can contribute other keys to this index.
	filter := remapping == ""
	if index != "" && !filter {
		_, _, yes, no, conditional := conditionalParts(remapping)
		filter = conditional && (yes == parameter && no == "never" || yes == "never" && no == parameter)
	}
	for _, key := range keys {
		if !literalMappedKey(key) {
			return nil, false
		}
		if index != "" && filter && propertyKey(key) != propertyKey(index) {
			continue
		}
		origin := s.child()
		origin.arguments = map[string]typeMember{parameter: {name: key, scope: s}}
		name := key
		if remapping != "" {
			name = origin.resolveAlias(remapping, seen)
			if name == "never" {
				continue
			}
			if !literalMappedKey(name) {
				return nil, false
			}
		}
		member := typeMember{name: value, scope: origin}
		if instance, found := instances[key]; found {
			member = instance
		}
		var field typeField
		var found bool
		if sourceShape != nil {
			field, found = sourceShape.field(key)
		}
		identity := directIndex && found && indexedSource == source
		if identity {
			// Identity mappings already have the source member in its
			// declaration scope. Re-indexing would rebuild the source for
			// every property, including all remapped keys.
			member = field.readType()
		} else if directIndex && found && field.optional {
			// readType adds undefined after projection. Appending it to T[P]
			// would prevent resolving the original index.
			member = field.member
		} else if directIndex {
			if original, known := (typeMember{name: indexedSource, scope: s}).at(key, seen); known {
				member.declarationPath, member.declaration = original.source()
			}
		}
		if member.declaration == nil && found {
			member.declarationPath, member.declaration = field.member.source()
		}
		optional := modifier == "?" || modifier == "+?" || modifier == "" && field.optional
		readOnlyMember := readonly || !removeReadonly && field.readonly
		if modifier == "-?" {
			// A direct projection already carries its declaration scope.
			// Rendering first erases the parentheses of nullable callbacks.
			resolved := member.name
			if !identity {
				resolved = member.resolvedName(seen)
			}
			resolved = strings.TrimSuffix(resolved, "?")
			var present []string
			for _, alternative := range splitTypeList(unparenthesizedType(resolved), '|') {
				// Removing optionality still permits an explicitly declared null.
				if unparenthesizedType(alternative) != "undefined" {
					present = append(present, alternative)
				}
			}
			if len(present) == 0 {
				present = append(present, "never")
			}
			member.name = strings.Join(present, " | ")
		}
		shape.fields = append(shape.fields, typeField{
			name: name, optional: optional, member: member, readonly: readOnlyMember,
		})
	}
	return shape, true
}
