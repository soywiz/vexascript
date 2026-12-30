package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func isGeneratorTypeName(name string, async bool) bool {
	switch name {
	case "AsyncIterable", "AsyncIterator", "AsyncIterableIterator", "AsyncGenerator", "AsyncIteratorObject":
		return async
	case "Generator", "Iterator", "IteratorObject", "IterableIterator", "Iterable":
		return !async
	}
	return false
}

func iterableElement(name string) (string, bool) {
	if members := splitTypeList(name, '|'); len(members) > 1 {
		async := false
		elements := make([]string, 0, len(members))
		for _, member := range members {
			element, memberAsync := iterableElement(member)
			if element == "" {
				return "", false
			}
			elements = append(elements, element)
			async = async || memberAsync
		}
		return joinedTypeUnion(elements), async
	}
	if element, _, array := arrayType(name); array {
		return element, false
	}
	if elements, tuple := tupleElements(name); tuple {
		return joinedTypeUnion(elements), false
	}
	if primitive, literal := literalPrimitive(name); literal && primitive == "string" {
		return "string", false
	}
	base, arguments := typeReference(name)
	if isGeneratorTypeName(base, true) {
		if len(arguments) > 0 {
			return arguments[0], true
		}
		return "unknown", true
	}
	switch base {
	case "string", "String":
		return "string", false
	case "any":
		return "any", false
	case "Array", "ReadonlyArray", "Set", "ReadonlySet",
		"ArrayIterator", "MapIterator", "SetIterator", "StringIterator", "RegExpStringIterator":
		if len(arguments) > 0 {
			return arguments[0], false
		}
	case "Map", "ReadonlyMap":
		if len(arguments) >= 2 {
			return "[" + strings.Join(arguments[:2], ", ") + "]", false
		}
	case "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float16Array", "Float32Array", "Float64Array":
		return "number", false
	case "BigInt64Array", "BigUint64Array":
		return "bigint", false
	default:
		if len(arguments) > 0 && isGeneratorTypeName(base, false) {
			return arguments[0], false
		}
	}
	return "", false
}

func (r *Result) arraySpreadElement(spread *syntax.Spread, scope *scope) string {
	return r.arraySpreadElementType(spread, scope).name
}

func (r *Result) arraySpreadElementType(spread *syntax.Spread, scope *scope) typeMember {
	value := r.expressionType(spread.Argument, scope)
	if element, _ := iterableElement(value.name); element != "" {
		if parameter, known := value.scope.typeParameter(element); known {
			parameter.name = runtimeTypeArgument(parameter)
			return parameter
		}
		resolved := rewriteTypeNames(element, func(name string) (string, bool) {
			argument, found := value.scope.typeParameter(name)
			if !found {
				return "", false
			}
			return runtimeTypeArgument(argument), true
		})
		return typeMember{name: resolved, scope: value.scope}
	}
	if value.scope != nil {
		if element, async := r.iteratorProtocol(value); element != "" && !async {
			return typeMember{name: element, scope: value.scope}
		}
	}
	return typeMember{name: "unknown", scope: scope}
}

func (r *Result) iteratorProtocol(value typeMember) (string, bool) {
	base, arguments := typeReference(value.name)
	class, origin := value.scope.classType(base)
	if class == nil {
		return "", false
	}
	origin = specializeClass(class, origin, arguments, value.scope)
	for _, protocol := range []string{"[Symbol.asyncIterator]", "[Symbol.iterator]"} {
		member, exists := r.classContractMember(class, origin, protocol, make(map[*syntax.Class]bool))
		if !exists || !member.method {
			continue
		}
		if element := iteratorResultElement(member.typeRef, make(map[*syntax.Interface]bool)); element != "" {
			return element, protocol == "[Symbol.asyncIterator]"
		}
		return "unknown", protocol == "[Symbol.asyncIterator]"
	}
	return "", false
}

func iteratorResultElement(result typeMember, visited map[*syntax.Interface]bool) string {
	result = result.comparisonType()
	if element, _ := iterableElement(result.name); element != "" {
		return element
	}
	declaration, origin := resolveInterfaceContract(result.name, result.scope)
	if declaration == nil || visited[declaration] {
		return ""
	}
	visited[declaration] = true
	defer delete(visited, declaration)
	for _, base := range declaration.ExtendsTypes {
		if element := iteratorResultElement(typeMember{name: base.Name, scope: origin}, visited); element != "" {
			return element
		}
	}
	return ""
}

func (r *Result) rangeElementType(interval *syntax.Range) string {
	if r.Types[interval.Start] == "int" && r.Types[interval.End] == "int" {
		return "int"
	}
	return "number"
}

func (r *Result) iterationScope(iterator, iterable syntax.Node, parent *scope, kind string) (*scope, bool) {
	iterableType := r.expression(iterable, parent)
	valueType, async := iterableElement(iterableType)
	if valueType == "" && iterableType != "unknown" {
		value := r.expressionType(iterable, parent)
		if value.scope != nil {
			valueType, async = r.iteratorProtocol(value)
		}
	}
	if span, isRange := iterable.(*syntax.Range); isRange {
		valueType = r.rangeElementType(span)
	}
	if valueType == "" {
		if primitive := primitiveType(iterableType); kind == "of" && primitive != "" && primitive != "unknown" {
			r.addIssue(iterable, "MYL2000", "Type '%s' is not iterable", iterableType)
		}
		valueType = "any"
	}
	local := parent.child()
	name, declarationKind := iterator, "const"
	member := typeMember{name: valueType, scope: r.expressionScope(iterable, parent)}
	if original := r.expressionType(iterable, parent); original.scope != nil {
		if element, _ := iterableElement(original.name); element != "" {
			member = typeMember{name: element, scope: original.scope}
		}
	}
	switch variable := iterator.(type) {
	case *syntax.Identifier:
		existing := parent.lookup(variable.Name)
		writable := existing != nil && (existing.Kind == "let" || existing.Kind == "var" || existing.Kind == "parameter")
		_, isRange := iterable.(*syntax.Range)
		if kind != "" && (r.program.TypeScript || writable && !(kind == "in" && isRange)) {
			if kind == "in" {
				member = typeMember{name: "string", scope: parent}
			}
			r.destructuringWrite(iterator, member, local)
			return local, async
		}
	case *syntax.Object, *syntax.Array, *syntax.Member:
		r.destructuringWrite(iterator, member, local)
		return local, async
	case *syntax.LoopVariable:
		name, declarationKind = variable.Name, variable.DeclarationKind
	case *syntax.Variable:
		name, declarationKind = variable.Name, variable.DeclarationKind
		if variable.TypeAnnotation != nil {
			valueType = local.annotationType(variable.TypeAnnotation, valueType)
			member = typeMember{name: variable.TypeAnnotation.Name, scope: local}
		}
	}
	r.bindPattern(name, iterator, local, declarationKind, valueType)
	if identifier, ok := name.(*syntax.Identifier); ok && member.scope != parent {
		r.Bindings[identifier].member = member
	} else if pattern, ok := name.(*syntax.ArrayBinding); ok && member.scope != nil {
		for index, element := range pattern.Elements {
			item, bound := element.(*syntax.BindingItem)
			if !bound || item.Rest || item.TypeAnnotation != nil || item.Initializer != nil {
				continue
			}
			identifier, named := item.Name.(*syntax.Identifier)
			if !named {
				continue
			}
			if field, found := member.at(strconv.Itoa(index), make(map[aliasReference]bool)); found {
				r.Bindings[identifier].member = field.scope.scopedArgument(field.name, make(map[aliasReference]bool))
			}
		}
	}
	return local, async
}
