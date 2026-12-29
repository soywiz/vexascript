package analysis

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func isDestructuringTarget(node syntax.Node) bool {
	switch node.(type) {
	case *syntax.Array, *syntax.Object:
		return true
	}
	return false
}

// A destructuring assignment writes existing locations. Its result has the
// type of the original right hand side, including fields the pattern omits.
func (r *Result) destructuringWrite(target syntax.Node, source typeMember, s *scope) {
	switch node := target.(type) {
	case *syntax.Array:
		for index, value := range node.Elements {
			if hole, ok := value.(syntax.Base); ok && hole.Kind == syntax.ArrayHole {
				continue
			}
			if rest, ok := value.(*syntax.Spread); ok {
				r.destructuringWrite(rest.Argument, source, s)
			} else {
				r.destructuringWrite(value, expectedArrayElement(source, index), s)
			}
		}
		return
	case *syntax.Object:
		for _, entry := range node.Properties {
			switch field := entry.(type) {
			case *syntax.ObjectSpread:
				r.destructuringWrite(field.Argument, typeMember{}, s)
			case *syntax.ObjectEntry:
				name := objectPropertyName(field.Key)
				if field.Computed {
					r.expression(field.Key, s)
					name = computedObjectKey(field.Key, s)
				}
				var member typeMember
				if name != "" && source.scope != nil {
					member, _ = source.at(strconv.Quote(propertyKey(name)), make(map[aliasReference]bool))
				}
				r.destructuringWrite(field.Value, member, s)
			}
		}
		return
	case *syntax.Binary:
		if node.Operator == "=" {
			r.expression(node.Right, s)
			fallback := r.inferenceType(node.Right, s)
			if source.scope == nil || source.name == "undefined" || source.name == "unknown" {
				source = fallback
			}
			r.destructuringWrite(node.Left, source, s)
			return
		}
	}
	if !isAssignmentTarget(target) || syntax.IsOptionalChain(target) {
		r.addIssue(target, "MYL2000", "Invalid assignment target: left side must be an identifier or member access")
		return
	}
	previous := r.pureWriteTarget
	r.pureWriteTarget = target
	r.expression(target, s)
	r.pureWriteTarget = previous
	if r.skipTypeChecks || r.checkReadonlyWrite(target, s) || source.scope == nil {
		return
	}
	expected := r.expressionType(target, s)
	if expected.scope != nil && !r.knownContractAssignable(source, expected) {
		r.addIssue(target, "MYL2002", "Type '%s' is not assignable to type '%s'", source.comparisonType().name, expected.comparisonType().name)
	}
}

func isAssignmentTarget(node syntax.Node) bool {
	switch node.(type) {
	case *syntax.Identifier, *syntax.Member:
		return true
	default:
		return false
	}
}

func (r *Result) invalidUpdateType(name string, scope *scope) bool {
	for _, alternative := range splitTypeList(name, '|') {
		switch primitiveType(alternative) {
		case "int", "number", "long", "bigint", "unknown", "never":
		case "":
			base, _ := typeReference(alternative)
			class, _ := scope.classType(base)
			_, _, array := arrayType(alternative)
			_, tuple := tupleElements(alternative)
			if class != nil || array || tuple || r.Interface(base) != nil {
				return true
			}
		default:
			return true
		}
	}
	return false
}

func (r *Result) checkReadonlyWrite(target syntax.Node, scope *scope) bool {
	switch target := target.(type) {
	case *syntax.Identifier:
		if property, _, ok := r.ImplicitProperty(target); ok && property.Setter == "" {
			r.addIssue(target, "MYL2000", "Cannot assign to readonly member '%s'", target.Name)
			return true
		}
		if binding := r.Bindings[target]; binding != nil {
			_, variable := binding.Declaration.(*syntax.Variable)
			_, iterator := binding.Declaration.(*syntax.Identifier)
			_, loopVariable := binding.Declaration.(*syntax.LoopVariable)
			if (variable || iterator || loopVariable) && (binding.Kind == "const" || binding.Kind == "val") {
				r.addIssue(target, "MYL2009", "Cannot assign to '%s' because it is a constant", target.Name)
				return true
			}
		}
	case *syntax.Member:
		if extension, found := r.extensionMembers[target]; found {
			if extension.Setter != "" {
				return false
			}
			if extension.Getter {
				r.addIssue(target.Property, "MYL2000", "Cannot assign to readonly member '%s'", extension.Name)
				return true
			}
		}
		receiver := r.typeMembers[target.Object]
		if receiver.name == "" {
			receiver = typeMember{name: r.Types[target.Object], scope: scope}
		}
		if target.Computed && r.Types[target.Property] == "int" && readonlySequence(receiver) {
			r.addIssue(target.Property, "MYL2000", "Cannot assign through readonly index access")
			return true
		}
		if name := writePropertyName(target); name != "" && (readonlyClassProperty(target, receiver, name, scope) || readonlyTypeProperty(receiver, name)) {
			r.addIssue(target.Property, "MYL2000", "Cannot assign to readonly member '%s'", name)
			return true
		}
	}
	return false
}

func writePropertyName(target *syntax.Member) string {
	if !target.Computed {
		if name, ok := target.Property.(*syntax.Identifier); ok {
			return name.Name
		}
	}
	if name, ok := target.Property.(*syntax.Literal); ok && name.Kind == syntax.StringLiteral {
		return name.Value.(lexer.Text).String()
	}
	return ""
}

func readonlyClassProperty(target *syntax.Member, receiver typeMember, property string, scope *scope) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		base, _ := typeReference(alternative.name)
		class, origin := alternative.scope.classType(base)
		declaration, owner := declaredClassMember(class, origin, property)
		var readonly bool
		switch declaration := declaration.(type) {
		case *syntax.PrimaryParameter:
			if declaration.Readonly || declaration.DeclarationKind == "val" || declaration.DeclarationKind == "const" {
				return true
			}
		case *syntax.Field:
			readonly = declaration.Readonly
		case *syntax.Parameter:
			readonly = declaration.Readonly
		}
		if readonly && !target.Computed && !initializingReadonlyMember(target.Object, owner, scope) {
			return true
		}
	}
	return false
}

func initializingReadonlyMember(receiver syntax.Node, owner *syntax.Class, scope *scope) bool {
	identifier, ok := receiver.(*syntax.Identifier)
	if !ok || identifier.Name != "this" {
		return false
	}
	for current := scope; current != nil; current = current.parent {
		if method := current.enclosingMethod; method != nil {
			return method.Name.Name == "constructor" && current.parent.enclosingClass == owner
		}
		if current.enclosingClass != nil {
			break
		}
	}
	return false
}

func readonlyTypeProperty(receiver typeMember, property string) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		base, arguments := typeReference(name)
		if base == "Readonly" && len(arguments) == 1 {
			wrapped := typeMember{name: arguments[0], scope: alternative.scope}
			if _, present := wrapped.at(property, make(map[aliasReference]bool)); present {
				return true
			}
		}
		if shape, known := alternative.record(make(map[aliasReference]bool)); known {
			for _, field := range shape.fields {
				if field.readonly && propertyKey(field.name) == property {
					return true
				}
			}
		}
	}
	return false
}

func readonlySequence(receiver typeMember) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		if _, readonly, array := arrayType(name); readonly && array {
			return true
		}
		base, _ := typeReference(name)
		if strings.HasPrefix(name, "readonly [") || base == "ReadonlyArray" {
			return true
		}
	}
	return false
}

func (r *Result) checkAssignmentType(assignment *syntax.Binary, actual string, origin *scope) {
	expected := r.expressionType(assignment.Left, origin)
	_, literal := literalPrimitive(expected.name)
	if identifier, ok := assignment.Left.(*syntax.Identifier); ok && (assignment.Operator == "=" || literal) {
		if binding := r.Bindings[identifier]; binding != nil {
			if binding.member.scope != nil {
				expected = binding.member
			} else {
				expected = typeMember{name: binding.Type, scope: binding.declaredIn}
			}
		}
	}
	if member, ok := assignment.Left.(*syntax.Member); ok && !member.Computed {
		if name, ok := member.Property.(*syntax.Identifier); ok {
			binding := r.Bindings[name]
			if binding != nil && binding.setter != nil && len(binding.setter.Parameters) == 1 {
				expected = typeMember{name: typeName(binding.setter.Parameters[0].TypeAnnotation, "any"), scope: binding.declaredIn}
			}
		}
	}
	r.checkWriteType(assignment.Right, assignment.Right, actual, expected, origin)
}

func (r *Result) checkImportedReadonlyWriteType(assignment *syntax.Binary, actual string, origin *scope) {
	member, ok := assignment.Left.(*syntax.Member)
	if !ok || member.Computed {
		return
	}
	path, _ := r.MemberSource(member)
	if path == "" || path == origin.filePath() {
		return
	}
	expected := r.expressionType(member, origin)
	resolved := expected.resolvedName(make(map[aliasReference]bool))
	if !primitiveAssignmentType(resolved) || !primitiveAssignmentType(actual) || actual == "unknown" ||
		r.expressionAssignable(assignment.Right, actual, resolved) || r.annotatedAssignable(assignment.Right, actual, origin, expected) {
		return
	}
	r.CrossFileIssues = append(r.CrossFileIssues, Issue{
		Code: "MYL2002", Range: assignment.Right.Location(),
		Message: fmt.Sprintf("Type '%s' is not assignable to type '%s'", optionalTypeLabel(actual), optionalTypeLabel(resolved)),
	})
}

func (r *Result) checkWriteType(target, expression syntax.Node, actual string, expected typeMember, origin *scope) {
	resolved := expected.resolvedName(make(map[aliasReference]bool))
	if source := r.typeMembers[expression]; source.scope != nil {
		if compatible, checked := r.callableAssignments(source, expected); checked {
			if !compatible {
				actual, expected := callableAssignmentLabel(source), callableAssignmentLabel(expected)
				r.addIssue(target, "MYL2002", "Type '%s' is not assignable to type '%s'", actual, expected)
				r.nestedTypeMismatch(expression, actual, expected)
			}
			return
		}
	}
	if array, literal := expression.(*syntax.Array); literal && checksTupleElements(resolved) {
		if !r.arrayLiteralAssignable(array, resolved, origin, expected.scope, nil) {
			actual := r.tupleLiteralLabel(array)
			if label, named := expected.namespaceAliasLabel(); named {
				actual, resolved = r.Types[array], label
			}
			r.addIssue(target, "MYL2002", "Type '%s' is not assignable to type '%s'", actual, resolved)
			r.nestedTypeMismatch(expression, actual, resolved)
		}
		return
	}
	if !primitiveAssignmentType(resolved) || !primitiveAssignmentType(actual) || actual == "unknown" ||
		r.expressionAssignable(expression, actual, resolved) || r.annotatedAssignable(expression, actual, origin, expected) {
		return
	}
	actual = optionalTypeLabel(r.typeMembers[expression].diagnosticLabel(actual))
	resolved = optionalTypeLabel(expected.diagnosticLabel(resolved))
	r.addIssue(target, "MYL2002", "Type '%s' is not assignable to type '%s'", actual, resolved)
	r.nestedTypeMismatch(expression, actual, resolved)
}

func primitiveAssignmentType(name string) bool {
	for _, alternative := range splitTypeList(strings.TrimSuffix(name, "?"), '|') {
		if primitiveType(alternative) == "" {
			return false
		}
	}
	return true
}
