package analysis

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

func splitTypeList(text string, separator rune) []string {
	if !strings.ContainsRune(text, separator) {
		return []string{strings.TrimSpace(text)}
	}
	var parts []string
	start := 0
	walkTopLevelType(text, func(index int, ch rune) bool {
		if ch == separator {
			parts = append(parts, strings.TrimSpace(text[start:index]))
			start = index + 1
		}
		return true
	})
	return append(parts, strings.TrimSpace(text[start:]))
}

func arrayType(text string) (element string, readOnly, array bool) {
	element, array = strings.CutSuffix(text, "[]")
	if !array || arrayElementNeedsParens(element) {
		return "", false, false
	}
	element, readOnly = strings.CutPrefix(element, "readonly ")
	if element == "" {
		return "", false, false
	}
	return unparenthesizedType(element), readOnly, true
}

func arrayElementNeedsParens(element string) bool {
	return topLevelTypeIndex(element, "|") >= 0 || topLevelTypeIndex(element, "&") >= 0 ||
		topLevelTypeIndex(element, "=>") >= 0 || topLevelTypeIndex(element, " extends ") >= 0
}

func arrayTypeName(element string, readOnly bool) string {
	if arrayElementNeedsParens(element) {
		element = "(" + element + ")"
	}
	if readOnly {
		return "readonly " + element + "[]"
	}
	return element + "[]"
}

func walkTopLevelType(text string, visit func(int, rune) bool) {
	depth := 0
	var quote rune
	escaped := false
	for index, ch := range text {
		if quote != 0 {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == quote {
				quote = 0
			}
			continue
		}
		if depth == 0 && !visit(index, ch) {
			return
		}
		switch ch {
		case '"', '\'', '`':
			quote = ch
		case '(', '[', '{', '<':
			depth++
		case ')', ']', '}', '>':
			if ch != '>' || index == 0 || text[index-1] != '=' {
				depth = max(0, depth-1)
			}
		}
	}
}

func substituteTypeNames(text string, replacements map[string]string) string {
	if len(replacements) == 0 {
		return text
	}
	return rewriteTypeNames(text, func(name string) (string, bool) {
		replacement, exists := replacements[name]
		return replacement, exists
	})
}

func rewriteTypeNames(text string, replace func(string) (string, bool)) string {
	var result strings.Builder
	var quote rune
	escaped := false
	start, copied := -1, 0
	flush := func(end int) {
		if start < 0 {
			return
		}
		identifier := text[start:end]
		if replacement, ok := replace(identifier); ok && replacement != identifier && !typeLabel(text, start, end) {
			result.WriteString(text[copied:start])
			result.WriteString(replacement)
			copied = end
		}
		start = -1
	}
	for index, ch := range text {
		if quote != 0 {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '_' || ch == '$' || unicode.IsLetter(ch) || unicode.IsDigit(ch) {
			if start < 0 {
				start = index
			}
			continue
		}
		flush(index)
		if ch == '"' || ch == '\'' || ch == '`' {
			quote = ch
		}
	}
	flush(len(text))
	if copied == 0 {
		return text
	}
	result.WriteString(text[copied:])
	return result.String()
}

// A property or parameter can have the same spelling as a type parameter.
// A colon after the true branch of a conditional does not introduce a field.
func typeLabel(text string, start, end int) bool {
	left := strings.TrimRightFunc(text[:start], unicode.IsSpace)
	if strings.HasSuffix(left, ".") && !strings.HasSuffix(left, "...") {
		return true
	}
	right := strings.TrimLeftFunc(text[end:], unicode.IsSpace)
	if strings.HasPrefix(right, "?") {
		right = strings.TrimLeftFunc(right[1:], unicode.IsSpace)
	}
	return strings.HasPrefix(right, ":") && !strings.HasSuffix(left, "?")
}

func tupleElements(name string) ([]string, bool) {
	name = strings.TrimPrefix(name, "readonly ")
	if !strings.HasPrefix(name, "[") || !strings.HasSuffix(name, "]") || topLevelTypeIndex(name[1:], "]") != len(name)-2 {
		return nil, false
	}
	inner := name[1 : len(name)-1]
	if inner == "" {
		return nil, true
	}
	elements := splitTypeList(inner, ',')
	for i, element := range elements {
		colon := topLevelTypeIndex(element, ":")
		if colon < 0 {
			continue
		}
		label := strings.TrimSpace(element[:colon])
		label, rest := strings.CutPrefix(label, "...")
		label, optional := strings.CutSuffix(label, "?")
		if !typeIdentifier(label) {
			continue
		}
		value := strings.TrimSpace(element[colon+1:])
		if optional {
			value = joinedTypeUnion([]string{value, "undefined"})
		}
		if rest {
			value = "..." + value
		}
		elements[i] = value
	}
	return elements, true
}

func (r *Result) checkVariableInitializer(declaration *syntax.Variable, actual, expected string, origin *scope) {
	expression := declaration.Initializer
	target := typeMember{name: declaration.TypeAnnotation.Name, scope: origin}
	source := r.typeMembers[expression]
	if source.scope != nil {
		if compatible, checked := r.assignDistinctInterfaceTypes(source, target, nil); checked {
			if !compatible {
				r.assignmentMismatch(declaration, source.name, target.name)
			}
			return
		}
		if compatible, checked := r.callableAssignments(source, target); checked {
			if !compatible {
				r.assignmentMismatch(declaration, callableAssignmentLabel(source), callableAssignmentLabel(target))
			}
			return
		}
	}
	if member := r.typeMembers[expression]; member.shape != nil {
		shape, known := closedAssignmentShape(target)
		if !known {
			shape, known = r.classAssignmentShape(target.name, target.scope)
		}
		if known {
			if !r.assignableObjectFields(member.shape, shape, nil) {
				expected = target.name
				if compared := target.comparisonType(); strings.HasPrefix(compared.name, "{") {
					expected = structuralAssignmentDiagnostic(compared)
				}
				r.assignmentMismatch(declaration, structuralAssignmentDiagnostic(member), target.diagnosticLabel(expected))
			}
			return
		}
	}
	compared := target.comparisonType()
	if !r.expressionAssignable(expression, actual, expected) && !r.annotatedAssignable(expression, actual, origin, compared) {
		actual, expected = r.recordDiagnosticLabels(expression, actual, expected, compared.scope)
		r.assignmentMismatch(declaration, source.diagnosticLabel(actual), target.diagnosticLabel(expected))
	}
}

func (r *Result) assignmentMismatch(declaration *syntax.Variable, inferred, expected string) {
	if expression, ok := declaration.Initializer.(*syntax.Array); ok {
		if checksTupleElements(expected) {
			inferred = r.tupleLiteralLabel(expression)
		}
	}
	inferred, expected = optionalTypeLabel(inferred), optionalTypeLabel(expected)
	r.addIssue(declaration.Name, "MYL2002", "Type '%s' is not assignable to type '%s'", inferred, expected)
	r.nestedTypeMismatch(declaration.Initializer, inferred, expected)
}

func (r *Result) tupleLiteralLabel(array *syntax.Array) string {
	elements := make([]string, len(array.Elements))
	for i, element := range array.Elements {
		if nested, ok := element.(*syntax.Array); ok {
			elements[i] = r.tupleLiteralLabel(nested)
		} else {
			elements[i] = r.Types[element]
		}
	}
	return "[" + strings.Join(elements, ", ") + "]"
}

func checksTupleElements(target string) bool {
	if _, tuple := tupleElements(target); tuple {
		return true
	}
	element, _, array := arrayType(target)
	if array {
		return checksTupleElements(element)
	}
	return false
}

func (r *Result) nestedTypeMismatch(expression syntax.Node, actual, expected string) {
	if _, identifier := expression.(*syntax.Identifier); identifier {
		return
	}
	location := expression.Location()
	first, last, found := r.program.BoundaryTokens(location)
	if !found {
		return
	}
	label, final := first.Value.String(), last.Value.String()
	switch {
	case label != "" && final != "" && label != final:
		label += " ... " + final
	case label == "" && final != "":
		label = final
	case label == "" && first.Kind == lexer.String:
		label = "StringLiteral"
	case label == "":
		return
	}
	r.Issues = append(r.Issues, Issue{
		Code: "MYL2000", Range: location,
		Message: fmt.Sprintf("Nested type mismatch: expression '%v' is '%s' but expected '%s'", label, actual, expected),
	})
}

func (r *Result) expressionAssignable(expression syntax.Node, from, to string) bool {
	return r.expressionAssignableIn(expression, from, to, nil, nil)
}

func (r *Result) annotatedAssignable(expression syntax.Node, resolved string, source *scope, target typeMember) bool {
	actual := typeMember{name: resolved, scope: source}
	if member := r.typeMembers[expression]; member.scope != nil && member.name != "" {
		actual = member
	}
	actual = actual.comparisonType()
	return r.expressionAssignableIn(expression, actual.name, target.name, actual.scope, target.scope)
}

func (r *Result) expressionAssignableIn(expression syntax.Node, from, to string, source, target *scope) bool {
	return r.expressionAssignableGuarded(expression, from, to, source, target, nil)
}

func (r *Result) expressionAssignableGuarded(expression syntax.Node, from, to string, source, target *scope, records map[recordComparison]bool) bool {
	from, to = unparenthesizedType(from), unparenthesizedType(to)
	if array, literal := expression.(*syntax.Array); literal && checksTupleElements(to) {
		return r.arrayLiteralAssignable(array, to, source, target, records)
	}
	if from == to || from == "never" {
		if compatible, checked := r.assignDistinctInterfaceTypes(
			typeMember{name: from, scope: source}, typeMember{name: to, scope: target}, records,
		); checked {
			return compatible
		}
		return true
	}
	if conditional, ok := expression.(*syntax.Conditional); ok && dependsOnLiteral(to) {
		return r.expressionAssignableGuarded(conditional.Consequent, r.Types[conditional.Consequent], to, source, target, records) &&
			r.expressionAssignableGuarded(conditional.Alternate, r.Types[conditional.Alternate], to, source, target, records)
	}
	if required, optional := strings.CutSuffix(from, "?"); optional {
		if _, _, callable := functionTypeParts(from); !callable {
			return r.expressionAssignableGuarded(nil, required, to, source, target, records) &&
				r.expressionAssignableGuarded(nil, "undefined", to, source, target, records)
		}
	}
	if strings.ContainsRune(from, '|') {
		if sources := splitTypeList(from, '|'); len(sources) > 1 {
			for _, member := range sources {
				if !r.expressionAssignableGuarded(nil, member, to, source, target, records) {
					return false
				}
			}
			return true
		}
	}
	if assignable(from, to) || r.sameImportedNominal(from, to) || r.inheritsClass(from, to) || source != nil && target != nil && classAssignable(from, source, to, target) {
		return true
	}
	if strings.ContainsRune(from, '&') {
		if members := splitTypeList(from, '&'); len(members) > 1 {
			for _, member := range members {
				if r.expressionAssignableGuarded(nil, member, to, source, target, records) {
					return true
				}
			}
		}
	}
	if receiver, arguments := typeReference(to); (receiver == "Iterable" || receiver == "AsyncIterable") && len(arguments) > 0 {
		element, async := iterableElement(from)
		if receiver == "AsyncIterable" && element == "" {
			element, async = r.iteratorProtocol(typeMember{name: from, scope: source})
		}
		if element != "" && async == (receiver == "AsyncIterable") &&
			r.expressionAssignableGuarded(nil, element, arguments[0], source, target, records) {
			return true
		}
	}
	if to == "object" {
		// A generic interface keeps its type arguments through comparison
		// instead of being reduced to "object" like a plain interface.
		if declaration, _ := resolveInterfaceContract(from, source); declaration != nil {
			return true
		}
		base, _ := typeReference(from)
		class, _ := source.classType(base)
		_, _, array := r.assignmentArrayType(from, source, false)
		_, tuple := tupleElements(from)
		_, _, callable := functionTypeParts(from)
		_, record := recordTypeOf(typeMember{name: from, scope: source})
		if class != nil || r.classes[base].Declaration != nil || array || tuple || callable || record {
			return true
		}
	}
	if alternatives := splitTypeList(to, '|'); len(alternatives) > 1 {
		for _, alternative := range alternatives {
			if r.expressionAssignableGuarded(expression, from, alternative, source, target, records) {
				return true
			}
		}
		return false
	}
	if required, optional := strings.CutSuffix(to, "?"); optional {
		from = strings.TrimSuffix(from, "?")
		return r.expressionAssignableGuarded(expression, from, required, source, target, records)
	}
	if primitive, literal := literalPrimitive(from); literal && assignable(primitive, to) {
		return true
	}
	if parts := splitTypeList(to, '&'); len(parts) > 1 {
		for _, part := range parts {
			if !r.expressionAssignableGuarded(expression, from, part, source, target, records) {
				return false
			}
		}
		return true
	}
	if ambientInterfaceAssignable(from, source, to, target) || r.domLibrary && domTypeNames()[from] && domTypeNames()[to] &&
		r.interfaceExtendsReceiver(from, to) {
		return true
	}
	if right, known := objectShape(to, target); known {
		instance := typeMember{name: from, scope: source}
		left, object := objectShape(from, source)
		if !object {
			left, object = instance.classFieldsForAssignment(right)
		}
		if !object {
			if declaration, origin := resolveInterfaceContract(from, source); declaration != nil {
				left, object = interfaceShape(declaration, origin, make(map[aliasReference]bool), plainRecord)
			}
		}
		if object {
			if records == nil {
				records = make(map[recordComparison]bool)
			}
			comparison := recordComparison{instance, typeMember{name: to, scope: target}}
			if records[comparison] {
				return true
			}
			records[comparison] = true
			defer delete(records, comparison)
			return r.assignableObjectFields(left, right, records)
		}
	}
	if element, readonly, array := r.assignmentArrayType(from, source, false); array {
		if expected, targetReadonly, targetArray := r.assignmentArrayType(to, target, true); targetArray && (!readonly || targetReadonly) &&
			(element == "unknown" || r.expressionAssignableGuarded(nil, element, expected, source, target, records)) {
			return true
		}
	}
	if from == "object" {
		if member := r.typeMembers[expression]; member.shape != nil {
			if classShape, found := r.classAssignmentShape(to, target); found {
				return r.assignableObjectFields(member.shape, classShape, records)
			}
			if _, _, inline := inlineImportType(to); inline && target != nil {
				if shape, known := (typeMember{name: to, scope: target}).recordShape(make(map[aliasReference]bool), recordWithStringIndex); known {
					return r.assignableObjectFields(member.shape, shape, records)
				}
			}
			if _, parameters := typeReference(to); len(parameters) > 0 {
				if declaration, _ := resolveInterfaceContract(to, target); declaration != nil {
					if shape, known := (typeMember{name: to, scope: target}).record(make(map[aliasReference]bool)); known {
						return r.assignableObjectFields(member.shape, shape, records)
					}
				}
			}
		}
	}
	targetMember := typeMember{name: to, scope: target}
	if record, known := recordTypeOf(targetMember); known {
		if conditional, ok := expression.(*syntax.Conditional); ok {
			return r.recordValueAssignable(r.inferenceType(conditional.Consequent, source), targetMember, records) &&
				r.recordValueAssignable(r.inferenceType(conditional.Alternate, source), targetMember, records)
		}
		actual := typeMember{name: from, scope: source}
		if member := r.typeMembers[expression]; member.shape != nil {
			actual.shape = member.shape
		}
		return r.assignableToRecord(actual, targetMember, record, records)
	}
	if strings.ContainsRune(from, '<') && strings.ContainsRune(to, '<') {
		base, arguments := typeReference(from)
		targetBase, expected := typeReference(to)
		if base == targetBase && len(arguments) == len(expected) && len(arguments) > 0 {
			declaration, _ := resolveInterfaceContract(from, source)
			expectedDeclaration, _ := resolveInterfaceContract(to, target)
			if declaration != nil && declaration == expectedDeclaration {
				compatible, checked := r.assignInterfaceFields(typeMember{name: from, scope: source}, typeMember{name: to, scope: target}, records)
				if checked {
					return compatible
				}
			}
		}
		mutableToReadonly := (base == "Map" || base == "Set") && targetBase == "Readonly"+base && r.Interfaces[targetBase] == nil
		promiseToPromiseLike := base == "Promise" && targetBase == "PromiseLike" && r.Interfaces[targetBase] == nil
		if (base == targetBase || mutableToReadonly || promiseToPromiseLike) && len(arguments) > 0 && len(arguments) == len(expected) && r.classes[base].Declaration == nil {
			binding := standardGlobals().names[base]
			if binding == nil && (base == "ReadonlyMap" || base == "ReadonlySet") && r.Interfaces[base] == nil {
				binding = standardGlobals().names[strings.TrimPrefix(base, "Readonly")]
			}
			if binding != nil && binding.constructor != nil {
				for index, argument := range arguments {
					if !r.expressionAssignableGuarded(nil, argument, expected[index], source, target, records) {
						return false
					}
				}
				return true
			}
		}
	}
	if inherited, origin := resolveInterfaceContract(to, target); inherited != nil &&
		len(inherited.Members) == 0 && len(inherited.ExtendsTypes) > 0 {
		comparison := recordComparison{typeMember{name: from, scope: source}, typeMember{name: to, scope: target}}
		if !records[comparison] {
			if records == nil {
				records = make(map[recordComparison]bool)
			}
			records[comparison] = true
			defer delete(records, comparison)
			satisfiesParents := true
			for _, base := range inherited.ExtendsTypes {
				parent := (typeMember{name: base.Name, scope: origin}).comparisonType()
				if !r.expressionAssignableGuarded(expression, from, parent.name, source, parent.scope, records) {
					satisfiesParents = false
					break
				}
			}
			if satisfiesParents {
				return true
			}
		}
	}
	expression = r.literalSource(expression)
	if expected, err := strconv.ParseFloat(to, 64); err == nil {
		actual, isNumber := numberLiteralValue(expression)
		return isNumber && actual == expected
	}
	if literal, ok := expression.(*syntax.Literal); ok && literal.Kind == syntax.BooleanLiteral && (to == "true" || to == "false") {
		return strconv.FormatBool(literal.Value.(bool)) == to
	}
	if literal, ok := expression.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
		quoted, _ := literal.Value.(lexer.Text).MarshalJSON()
		return string(quoted) == to
	}
	if array, ok := expression.(*syntax.Array); ok {
		return r.arrayLiteralAssignable(array, to, source, target, records)
	}
	return false
}

func (r *Result) arrayLiteralAssignable(array *syntax.Array, expected string, source, target *scope, records map[recordComparison]bool) bool {
	elements, tuple := tupleElements(expected)
	elementType, _, homogeneous := r.assignmentArrayType(expected, target, true)
	if !homogeneous && (!tuple || len(array.Elements) != len(elements)) {
		return false
	}
	for i, element := range array.Elements {
		if !homogeneous {
			elementType = elements[i]
		}
		actual := typeMember{name: r.Types[element], scope: source}
		if spread, ok := element.(*syntax.Spread); ok && homogeneous {
			actual = r.arraySpreadElementType(spread, source).comparisonType()
		}
		if !r.expressionAssignableGuarded(element, actual.name, elementType, actual.scope, target, records) {
			return false
		}
	}
	return true
}

func (r *Result) assignmentArrayType(name string, origin *scope, target bool) (string, bool, bool) {
	if element, readonly, array := arrayType(name); array {
		return element, readonly, true
	}
	base, arguments := typeReference(name)
	// A bracket array still implements the standard array types when ambient
	// declarations augment those interfaces. Named sources keep their identity.
	if len(arguments) != 1 || (!target && r.Interface(base) != nil) {
		return "", false, false
	}
	if class, _ := origin.classType(base); class != nil {
		return "", false, false
	}
	switch base {
	case "Array":
		return arguments[0], false, true
	case "ReadonlyArray":
		return arguments[0], true, true
	case "ArrayLike", "ConcatArray":
		return arguments[0], true, target
	}
	return "", false, false
}

func (r *Result) classAssignmentShape(name string, origin *scope) (*typeShape, bool) {
	class, declaredIn := origin.classType(name)
	return classFieldAssignmentShape(class, declaredIn, nil)
}

func classFieldAssignmentShape(class *syntax.Class, declaredIn *scope, seen map[*syntax.Class]bool) (*typeShape, bool) {
	if class == nil || seen[class] || len(class.ImplementsTypes) != 0 || len(class.Delegates) != 0 || len(class.TypeParameters) != 0 {
		return nil, false
	}
	shape := &typeShape{}
	for _, parameter := range class.PrimaryParameters {
		if parameter.DeclarationKind == "" {
			continue
		}
		if parameter.AccessModifier == "private" || parameter.AccessModifier == "protected" {
			return nil, false
		}
		member := typeMember{name: typeName(parameter.TypeAnnotation, "any"), scope: declaredIn}
		shape.fields = append(shape.fields, typeField{name: parameter.Name.Name, member: member})
	}
	for _, node := range class.Members {
		switch declaration := node.(type) {
		case *syntax.Field:
			if declaration.Static {
				continue
			}
			if declaration.AccessModifier == "private" || declaration.AccessModifier == "protected" {
				return nil, false
			}
			member := typeMember{name: typeName(declaration.TypeAnnotation, "any"), scope: declaredIn}
			shape.fields = append(shape.fields, typeField{name: declaration.Name.Name, member: member, optional: declaration.Optional})
		case *syntax.Method:
			if declaration.Static {
				continue
			}
			if declaration.Name.Name != "constructor" {
				return nil, false
			}
			for _, parameter := range declaration.Parameters {
				if parameter.AccessModifier == "" && !parameter.Readonly {
					continue
				}
				if parameter.AccessModifier == "private" || parameter.AccessModifier == "protected" {
					return nil, false
				}
				if identifier, ok := parameter.Name.(*syntax.Identifier); ok {
					member := typeMember{name: typeName(parameter.TypeAnnotation, "any"), scope: declaredIn}
					shape.fields = append(shape.fields, typeField{name: identifier.Name, member: member, optional: parameter.Optional})
				}
			}
		}
	}
	if class.ExtendsType != nil {
		if seen == nil {
			seen = make(map[*syntax.Class]bool)
		}
		seen[class] = true
		parent, parentScope := declaredIn.classType(declaredIn.parentName(class))
		ancestorFields, known := classFieldAssignmentShape(parent, parentScope, seen)
		if !known {
			return nil, false
		}
		for _, field := range ancestorFields.fields {
			if _, overridden := shape.field(field.name); !overridden {
				shape.fields = append(shape.fields, field)
			}
		}
	}
	return shape, true
}

// Interfaces with the same spelling can come from different module scopes.
func (r *Result) assignDistinctInterfaceTypes(source, target typeMember, records map[recordComparison]bool) (bool, bool) {
	if source.name != target.name || source.scope == target.scope || source.scope == nil || target.scope == nil {
		return false, false
	}
	from, _ := resolveInterfaceContract(source.name, source.scope)
	to, _ := resolveInterfaceContract(target.name, target.scope)
	if from == nil || to == nil || from == to {
		return false, false
	}
	return r.assignInterfaceFields(source, target, records)
}

func (r *Result) assignInterfaceFields(source, target typeMember, records map[recordComparison]bool) (bool, bool) {
	if records == nil {
		records = make(map[recordComparison]bool)
	}
	pair := recordComparison{source, target}
	if records[pair] {
		return true, true
	}
	records[pair] = true
	defer delete(records, pair)
	fromFields, actual := source.record(make(map[aliasReference]bool))
	toFields, expected := target.record(make(map[aliasReference]bool))
	if !actual || !expected {
		return false, false
	}
	return r.assignableObjectFields(fromFields, toFields, records), true
}

func (r *Result) assignableObjectFields(source, target *typeShape, records map[recordComparison]bool) bool {
	for _, expected := range target.fields {
		actual, exists := source.field(expected.name)
		if !exists {
			if expected.optional {
				continue
			}
			return false
		}
		from, to := actual.readType(), expected.readType()
		if to.method != nil && strings.Contains(from.name, "=>") {
			to.name = fieldContractMember(expected).label()
		}
		if strings.Contains(from.name, "=>") && strings.Contains(to.name, "=>") {
			if compatible, checked := r.callableAssignments(from, to); checked {
				if !compatible {
					return false
				}
				continue
			}
		}
		if !r.recordValueAssignable(from, to, records) {
			return false
		}
	}
	return true
}

func numberLiteralValue(expression syntax.Node) (float64, bool) {
	switch expression := expression.(type) {
	case *syntax.Literal:
		if expression.Kind == syntax.IntLiteral || expression.Kind == syntax.FloatLiteral {
			return expression.Value.(float64), true
		}
	case *syntax.Unary:
		if expression.Operator == "+" {
			return numberLiteralValue(expression.Argument)
		}
		if expression.Operator == "-" {
			value, number := numberLiteralValue(expression.Argument)
			return -value, number
		}
	}
	return 0, false
}
