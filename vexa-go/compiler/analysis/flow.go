package analysis

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type flowReference struct {
	binding *Binding
	path    string
}

func (r *Result) flowReference(expression syntax.Node) flowReference {
	return r.stableFlowReference(expression, false)
}

func (r *Result) stableFlowReference(expression syntax.Node, allowOptional bool) flowReference {
	switch node := expression.(type) {
	case *syntax.Identifier:
		return flowReference{binding: r.Bindings[node]}
	case *syntax.Member:
		if property, ok := node.Property.(*syntax.Identifier); ok && !node.Computed && (allowOptional || !node.Optional) {
			reference := r.stableFlowReference(node.Object, allowOptional)
			if reference.binding != nil {
				reference.path += "." + property.Name
				return reference
			}
		}
	case *syntax.NonNull:
		return r.stableFlowReference(node.Expression, allowOptional)
	case *syntax.Assertion:
		return r.stableFlowReference(node.Expression, allowOptional)
	}
	return flowReference{}
}

func (s *scope) narrowedType(reference flowReference) typeMember {
	for current := s; current != nil; current = current.parent {
		if selected, exists := current.narrowed[reference]; exists {
			return selected
		}
	}
	return typeMember{}
}

func (s *scope) setNarrowedType(reference flowReference, narrowed typeMember) {
	if s.narrowed == nil {
		s.narrowed = make(map[flowReference]typeMember)
	}
	s.narrowed[reference] = narrowed
}

// An empty entry masks an inherited fact without changing a sibling branch.
func (s *scope) invalidateMemberNarrowings(reference flowReference) {
	prefix := reference.path + "."
	for current := s; current != nil; current = current.parent {
		for name := range current.narrowed {
			if name.binding == reference.binding && (strings.HasPrefix(name.path, prefix) || name.path != "" && name.path == reference.path) {
				s.setNarrowedType(name, typeMember{})
			}
		}
	}
}

func (s *scope) bindingType(binding *Binding) string {
	if narrowed := s.narrowedType(flowReference{binding: binding}); narrowed.name != "" {
		return narrowed.name
	}
	return binding.Type
}

func (r *Result) conditionScope(condition syntax.Node, parent *scope, truthy bool) *scope {
	local := parent.child()
	r.narrowCondition(condition, local, truthy)
	return local
}

func (r *Result) narrowCondition(condition syntax.Node, target *scope, truthy bool) {
	switch condition := condition.(type) {
	case *syntax.Unary:
		if condition.Operator == "!" {
			r.narrowCondition(condition.Argument, target, !truthy)
		}
	case *syntax.Identifier, *syntax.Member:
		r.narrowDiscriminant(condition, target, "true", truthy, true)
		if truthy {
			r.narrowFlowReference(condition, r.stableFlowReference(condition, true), target, keepsNonNullish)
			r.narrowOptionalReceivers(condition, target)
		}
	case *syntax.Call:
		if truthy && syntax.IsOptionalChain(condition) {
			r.narrowOptionalReceivers(condition, target)
		}
		r.narrowPredicateCall(condition, target, truthy)
	case *syntax.Is:
		if condition.Right.Kind == syntax.PatternType {
			r.narrowInstance(condition.Left, condition.Right.Type, target, truthy)
		}
	case *syntax.Binary:
		switch condition.Operator {
		case "instanceof":
			if class, ok := condition.Right.(*syntax.Identifier); ok {
				r.narrowInstance(condition.Left, class, target, truthy)
			}
		case "in":
			if interval, ok := condition.Right.(*syntax.Range); ok {
				r.narrowRangeMembership(condition.Left, interval, target, truthy)
			} else if key, ok := condition.Left.(*syntax.Literal); ok && key.Kind == syntax.StringLiteral {
				r.narrowPropertyMembership(condition.Right, key.Value.(lexer.Text).String(), target, truthy)
			}
		case "&&", "||":
			if truthy == (condition.Operator == "&&") {
				r.narrowCondition(condition.Left, target, truthy)
				r.narrowCondition(condition.Right, target, truthy)
			} else {
				r.mergeShortCircuitNarrowings(condition, target, truthy)
			}
		case "==", "===", "!=", "!==":
			matches := truthy != (condition.Operator == "!=" || condition.Operator == "!==")
			strict := condition.Operator == "===" || condition.Operator == "!=="
			if r.narrowPrimitiveTypeof(condition.Left, condition.Right, target, matches) ||
				r.narrowPrimitiveTypeof(condition.Right, condition.Left, target, matches) {
				return
			}
			expression := condition.Left
			checked := r.comparedFlowType(condition.Right)
			if checked == "" {
				expression = condition.Right
				checked = r.comparedFlowType(condition.Left)
			}
			if checked == "null" || checked == "undefined" {
				r.narrowReference(expression, target, func(member string) bool { return (member == checked) == matches })
			} else if checked != "" {
				r.narrowDiscriminant(expression, target, checked, matches, false)
				r.narrowLiteralReference(expression, target, func(literal string) bool { return (literal == checked) == matches })
				if strict && matches {
					r.narrowMatchingLiteral(expression, target, checked)
				}
			}
			r.narrowOptionalComparison(condition.Left, condition.Right, target, matches, strict)
			r.narrowOptionalComparison(condition.Right, condition.Left, target, matches, strict)
		}
	}
}

func (r *Result) narrowPrimitiveTypeof(expression, tag syntax.Node, target *scope, matches bool) bool {
	unary, ok := expression.(*syntax.Unary)
	value, literal := tag.(*syntax.Literal)
	if !ok || unary.Operator != "typeof" || !literal || value.Kind != syntax.StringLiteral {
		return false
	}
	checked := value.Value.(lexer.Text).String()
	switch checked {
	case "string", "number", "bigint", "boolean", "symbol", "undefined", "object":
	default:
		return false
	}
	reference := r.stableFlowReference(unary.Argument, matches && checked != "undefined")
	if reference.binding == nil {
		return true
	}
	original := target.narrowedType(reference).name
	if original == "" {
		original = r.Types[unary.Argument]
	}
	if original == "" {
		return true
	}
	members := splitTypeList(original, '|')
	if defined, optional := strings.CutSuffix(original, "?"); len(members) == 1 && optional {
		members = []string{defined, "undefined"}
	}
	var narrowed []string
	for _, member := range members {
		if checked == "object" {
			if member == "any" || member == "unknown" {
				if matches {
					narrowed = append(narrowed, "object", "null")
				} else {
					narrowed = append(narrowed, member)
				}
				continue
			}
			_, _, function := functionTypeParts(member)
			object := !function && (member == "null" || r.expressionAssignableIn(nil, member, "object", target, target))
			if matches && object || !matches && (!object || member == "object") {
				narrowed = append(narrowed, member)
			}
			continue
		}
		tag := primitiveType(member)
		switch member {
		case "int":
			tag = "number"
		case "long":
			tag = "bigint"
		case "void":
			tag = "undefined"
		case "symbol":
			tag = "symbol"
		}
		if tag == checked {
			if matches {
				narrowed = append(narrowed, member)
			}
		} else if !matches {
			narrowed = append(narrowed, member)
		} else if member == "any" || member == "unknown" || member == "numeric" && (checked == "number" || checked == "bigint") {
			narrowed = append(narrowed, checked)
		}
	}
	selected := "never"
	if len(narrowed) > 0 {
		selected = joinedTypeUnion(narrowed)
	}
	target.setNarrowedType(reference, typeMember{name: selected, scope: r.expressionScope(unary.Argument, target)})
	if matches && checked != "undefined" {
		r.narrowOptionalReceivers(unary.Argument, target)
	}
	return true
}

func (r *Result) narrowRangeMembership(expression syntax.Node, interval *syntax.Range, target *scope, truthy bool) {
	identifier, ok := expression.(*syntax.Identifier)
	if !ok {
		return
	}
	reference := r.flowReference(identifier)
	if reference.binding == nil {
		return
	}
	checked := r.rangeElementType(interval)
	if !truthy {
		r.narrowReference(identifier, target, func(member string) bool { return !assignable(member, checked) })
		return
	}
	prior := target.bindingType(reference.binding)
	members := splitTypeList(prior, '|')
	if len(members) > 1 && !slices.ContainsFunc(members, func(member string) bool { return assignable(checked, member) }) {
		checked = "never"
	}
	target.setNarrowedType(reference, typeMember{name: checked, scope: target})
}

func (r *Result) narrowPropertyMembership(expression syntax.Node, property string, target *scope, truthy bool) {
	reference := r.flowReference(expression)
	if reference.binding == nil {
		return
	}
	receiver := target.narrowedType(reference)
	if receiver.scope == nil {
		receiver = r.expressionType(expression, target)
	}
	branches := receiver.unionAlternatives(make(map[aliasReference]bool))
	key := strconv.Quote(property)
	if len(branches) < 2 {
		if truthy && receiver.name != "any" && receiver.name != "unknown" && receiver.name != "never" &&
			r.expressionAssignableIn(expression, receiver.name, "object", receiver.scope, target) {
			if _, present := receiver.at(key, make(map[aliasReference]bool)); !present {
				if receiver.shape == nil {
					receiver.name += " & { " + key + ": unknown }"
				} else {
					field := typeField{name: key, member: typeMember{name: "unknown", scope: receiver.scope}}
					receiver.shape = &typeShape{fields: slices.Concat(receiver.shape.fields, []typeField{field})}
				}
				target.setNarrowedType(reference, receiver)
			}
		}
		return
	}
	var selected []typeMember
	for _, branch := range branches {
		field, present := branch.at(key, make(map[aliasReference]bool))
		if _, _, array := arrayType(branch.name); array && property == "length" {
			field, present = typeMember{name: "number", scope: branch.scope}, true
		}
		if record, known := recordTypeOf(branch); known && record.open {
			selected = append(selected, branch)
			continue
		}
		if truthy && (present || !branch.hasKnownMembershipShape()) ||
			!truthy && (!present || r.expressionAssignableIn(nil, "undefined", field.resolvedName(make(map[aliasReference]bool)), nil, field.scope)) {
			selected = append(selected, branch)
		}
	}
	if len(selected) != len(branches) {
		target.setNarrowedAlternatives(reference, selected, receiver.scope)
	}
}

func (s *scope) setNarrowedAlternatives(reference flowReference, selected []typeMember, fallback *scope) {
	if len(selected) == 0 {
		s.setNarrowedType(reference, typeMember{name: "never", scope: fallback})
		return
	}
	if len(selected) == 1 {
		branch := selected[0]
		// A specific inline union branch is a closed record. Preserve its
		// fields without treating a generic callback constraint as closed.
		if branch.shape == nil && strings.HasPrefix(branch.name, "{") {
			branch.shape, _ = branch.record(make(map[aliasReference]bool))
		}
		s.setNarrowedType(reference, branch)
		return
	}
	origin := selected[0].scope
	names := make([]string, len(selected))
	for index, member := range selected {
		if member.scope != origin {
			return
		}
		names[index] = member.name
	}
	s.setNarrowedType(reference, typeMember{name: joinedTypeUnion(names), scope: origin})
}

func (member typeMember) hasKnownMembershipShape() bool {
	if member.shape != nil {
		return true
	}
	if _, _, array := arrayType(member.name); array {
		return true
	}
	if _, object := objectShape(member.name, member.scope); object {
		return true
	}
	base, _ := typeReference(member.name)
	if class, _ := member.scope.classType(base); class != nil {
		return true
	}
	for owner := member.scope; owner != nil; owner = owner.parent {
		if alias, found := owner.aliasAt(base); found {
			return alias.object != nil
		}
	}
	return false
}

func (r *Result) mergeShortCircuitNarrowings(condition *syntax.Binary, target *scope, truthy bool) {
	left := r.conditionScope(condition.Left, target, truthy)
	right := r.conditionScope(condition.Left, target, !truthy)
	r.narrowCondition(condition.Right, right, truthy)
	for reference, before := range left.narrowed {
		after, found := right.narrowed[reference]
		if !found || before.scope != after.scope {
			continue
		}
		var names []string
		for _, narrowed := range []typeMember{before, after} {
			for _, member := range splitTypeList(narrowed.name, '|') {
				if member != "never" && !slices.Contains(names, member) {
					names = append(names, member)
				}
			}
		}
		name := strings.Join(names, " | ")
		if name == "" {
			name = "never"
		}
		target.setNarrowedType(reference, typeMember{name: name, scope: before.scope})
	}
}

func (r *Result) narrowDiscriminant(expression syntax.Node, target *scope, checked string, matches, booleanOnly bool) {
	r.narrowDiscriminantSelection(expression, target, booleanOnly, func(literal string) bool { return (literal == checked) == matches })
}

func (r *Result) narrowDiscriminantSelection(expression syntax.Node, target *scope, booleanOnly bool, keep func(string) bool) {
	access, ok := expression.(*syntax.Member)
	if !ok || access.Optional || access.Computed {
		return
	}
	property, ok := access.Property.(*syntax.Identifier)
	if ok {
		r.narrowDiscriminantField(access.Object, property.Name, target, booleanOnly, keep)
	}
}

func (r *Result) narrowDiscriminantField(subject syntax.Node, key string, target *scope, booleanOnly bool, keep func(string) bool) {
	reference := r.flowReference(subject)
	if reference.binding == nil {
		return
	}
	receiver := target.narrowedType(reference)
	if receiver.scope == nil {
		receiver = r.expressionType(subject, target)
	}
	branches := receiver.unionAlternatives(make(map[aliasReference]bool))
	if len(branches) < 2 {
		return
	}
	var selected []typeMember
	for _, branch := range branches {
		field, found := branch.at(strconv.Quote(key), make(map[aliasReference]bool))
		if !found {
			return
		}
		literal := field.resolvedName(make(map[aliasReference]bool))
		primitive, isLiteral := literalPrimitive(literal)
		if !isLiteral || booleanOnly && primitive != "boolean" {
			return
		}
		if keep(literal) {
			selected = append(selected, branch)
		}
	}
	if len(selected) != len(branches) {
		target.setNarrowedAlternatives(reference, selected, receiver.scope)
	}
}

func (r *Result) narrowMatchingLiteral(expression syntax.Node, target *scope, literal string) {
	reference := r.stableFlowReference(expression, true)
	if reference.binding == nil {
		return
	}
	original := target.narrowedType(reference)
	if original.name == "" {
		original = r.expressionType(expression, target)
	}
	if original.name == "" {
		original = typeMember{name: r.Types[expression], scope: target}
	}
	if original.name == "never" {
		return
	}
	if original.name == "any" || original.name == "unknown" ||
		r.expressionAssignableIn(nil, literal, original.name, nil, original.scope) {
		target.setNarrowedType(reference, typeMember{name: literal})
	}
}

func (r *Result) narrowLiteralReference(expression syntax.Node, target *scope, keep func(string) bool) {
	reference := r.flowReference(expression)
	if reference.binding == nil {
		return
	}
	prior := target.narrowedType(reference)
	if prior.name == "" {
		prior = r.expressionType(expression, target)
	}
	if prior.scope == nil {
		prior.scope = reference.binding.declaredIn
	}
	var selected []string
	for _, branch := range splitTypeList(prior.resolvedName(make(map[aliasReference]bool)), '|') {
		if _, literal := literalPrimitive(branch); !literal {
			return
		}
		if keep(branch) {
			selected = append(selected, branch)
		}
	}
	typeName := strings.Join(selected, " | ")
	if typeName == "" {
		typeName = "never"
	}
	target.setNarrowedType(reference, typeMember{name: typeName})
}

func (r *Result) switchClauseScope(discriminant syntax.Node, clause *syntax.SwitchCase, all []*syntax.SwitchCase, parent *scope) *scope {
	scope := parent.child()
	scope.names = parent.names
	if clause.Test != nil {
		literal := r.comparedFlowType(clause.Test)
		if literal != "" {
			// A case label supplies its own discriminant. Select that variant
			// from the declared union even after an earlier guard returned.
			if access, ok := discriminant.(*syntax.Member); ok {
				ref := r.flowReference(access.Object)
				if ref.binding != nil && ref.path == "" && parent.narrowedType(ref).shape != nil {
					scope.setNarrowedType(ref, typeMember{name: ref.binding.Type, scope: ref.binding.declaredIn})
				}
			}
			r.narrowDiscriminant(discriminant, scope, literal, true, false)
			r.narrowLiteralReference(discriminant, scope, func(member string) bool { return member == literal })
		}
		return scope
	}
	labels := make(map[string]bool)
	for _, candidate := range all {
		if candidate.Test == nil {
			continue
		}
		literal := r.comparedFlowType(candidate.Test)
		if literal == "" {
			return scope
		}
		labels[literal] = true
	}
	keep := func(member string) bool { return !labels[member] }
	r.narrowDiscriminantSelection(discriminant, scope, false, keep)
	r.narrowLiteralReference(discriminant, scope, keep)
	return scope
}

func (r *Result) comparedFlowType(expression syntax.Node) string {
	actual := r.Types[expression]
	if literal, ok := expression.(*syntax.Literal); ok && actual == "" {
		actual = literalType(literal)
	}
	if actual == "null" || actual == "undefined" {
		return actual
	}
	literal := argumentLiteralName(expression, actual)
	if _, known := literalPrimitive(literal); known {
		return literal
	}
	return ""
}

func (r *Result) narrowOptionalComparison(expression, other syntax.Node, target *scope, equal, strict bool) {
	if !syntax.IsOptionalChain(expression) {
		return
	}
	compared := r.expressionType(other, target).comparisonType()
	if compared.name == "" {
		return
	}
	for owner := compared.scope; owner != nil; owner = owner.parent {
		if slices.ContainsFunc(owner.declaredTypeParameters, func(parameter *syntax.TypeParameter) bool {
			return parameter.Name.Name == compared.name
		}) {
			return
		}
	}
	couldEqualUndefined := r.expressionAssignableIn(nil, "undefined", compared.name, nil, compared.scope) ||
		!strict && r.expressionAssignableIn(nil, "null", compared.name, nil, compared.scope)
	mustEqualUndefined := compared.name == "undefined" || !strict && compared.name == "null"
	if equal && !couldEqualUndefined || !equal && mustEqualUndefined {
		r.narrowOptionalReceivers(expression, target)
	}
}

func (r *Result) narrowOptionalReceivers(expression syntax.Node, target *scope) {
	switch node := expression.(type) {
	case *syntax.Member:
		if node.Optional {
			r.narrowFlowReference(node.Object, r.stableFlowReference(node.Object, true), target, keepsNonNullish)
		}
		r.narrowOptionalReceivers(node.Object, target)
	case *syntax.Call:
		if node.Optional {
			r.narrowFlowReference(node.Callee, r.stableFlowReference(node.Callee, true), target, keepsNonNullish)
		}
		r.narrowOptionalReceivers(node.Callee, target)
	}
}

func (r *Result) narrowAfterGuardInitialization(branch syntax.Node, target, bypass *scope) {
	statements := []syntax.Node{branch}
	if block, ok := branch.(*syntax.Block); ok {
		statements = block.Body
	}
	r.narrowAfterInitializations(statements, target, bypass)
}

// The successful try path is the only one reaching the next statement
// when the catch always transfers control elsewhere.
func (r *Result) tryWritesReachContinuation(statement *syntax.Try) bool {
	return statement.CatchClause == nil || r.statementStopsFlow(statement.CatchClause.Body)
}

func (r *Result) narrowAfterInitializations(statements []syntax.Node, target, bypass *scope) {
	for _, child := range statements {
		if block, ok := child.(*syntax.Try); ok && r.tryWritesReachContinuation(block) {
			r.narrowAfterInitializations(block.TryBlock.Body, target, bypass)
			continue
		}
		expression, ok := child.(*syntax.Expression)
		if !ok || expression.Kind != syntax.ExpressionStatement {
			continue
		}
		assignment, ok := expression.Expression.(*syntax.Binary)
		if !ok || assignment.Operator != "=" {
			continue
		}
		var alternate typeMember
		if bypass != nil {
			alternate = bypass.narrowedType(r.flowReference(assignment.Left))
			// An unknown bypass can cancel a previous fact but cannot establish a new one.
			if alternate.name == "" {
				alternate.name = "unknown"
			}
		}
		r.narrowAfterInitialization(assignment, target, alternate)
	}
}

func (r *Result) narrowAfterInitialization(assignment *syntax.Binary, target *scope, alternate typeMember) {
	reference := r.flowReference(assignment.Left)
	binding := reference.binding
	if binding == nil || binding.Name == nil || target.lookup(binding.Name.Name) != binding {
		return
	}
	target.invalidateMemberNarrowings(reference)
	assigned := r.Types[assignment.Right]
	knownValue := func(name string) bool {
		return name != "" && name != "any" && name != "unknown" && keepsNonNullish(name) && !nullishUnion(name)
	}
	if alternate.name != "" && !knownValue(alternate.name) {
		return
	}
	if reference.path != "" {
		// Keep the declared field shape and its origin, even for an object literal.
		declared := r.Types[assignment.Left]
		if nullishUnion(declared) && knownValue(assigned) {
			member := r.expressionType(assignment.Left, target)
			if r.expressionAssignableIn(assignment.Right, assigned, declared, target, member.scope) {
				member.name = assertedNonNullType(member.name)
				target.setNarrowedType(reference, member)
			}
		}
		return
	}
	if binding.Kind != "let" && binding.Kind != "var" || !nullishUnion(binding.Type) {
		return
	}
	// A write invalidates an exact nullish guard. Retain the nullish part
	// of the new union so an unguarded member access is still diagnosed.
	replacesNullish := alternate.name == "" && assignment.Operator == "=" &&
		isNullishType(target.narrowedType(reference).name) && nullishUnion(assigned)
	if !replacesNullish && !knownValue(assigned) ||
		!r.expressionAssignableIn(assignment.Right, assigned, binding.Type, target, binding.declaredIn) || !r.hasSingleAssignment(binding.Name.Name) {
		return
	}
	if alternate.name == "" {
		alternate = r.expressionType(assignment.Right, target)
	} else if !r.expressionAssignableIn(assignment.Right, assigned, alternate.name, target, alternate.scope) {
		alternate = typeMember{name: joinedTypeUnion([]string{alternate.name, assigned}), scope: target}
	}
	target.setNarrowedType(reference, alternate)
}

func (r *Result) hasSingleAssignment(name string) bool {
	if r.assignmentCounts == nil {
		r.assignmentCounts = make(map[string]int)
		syntax.Walk(r.program, func(node syntax.Node) {
			var written syntax.Node
			switch node := node.(type) {
			case *syntax.Binary:
				if node.Kind == syntax.AssignmentExpression {
					written = node.Left
				}
			case *syntax.Update:
				written = node.Argument
			case *syntax.ForEach:
				written = node.Iterator
			}
			if identifier, ok := written.(*syntax.Identifier); ok {
				r.assignmentCounts[identifier.Name]++
			}
		})
	}
	return r.assignmentCounts[name] == 1
}

func (r *Result) narrowAfterLogicalGuard(guard *syntax.Binary, target *scope) {
	switch guard.Operator {
	case "&&", "||":
		r.narrowCondition(guard.Left, target, guard.Operator == "||")
	case "??":
		r.narrowReference(guard.Left, target, keepsNonNullish)
		r.narrowOptionalReceivers(guard.Left, target)
	}
}

func (r *Result) narrowReference(expression syntax.Node, target *scope, keep func(string) bool) {
	r.narrowFlowReference(expression, r.flowReference(expression), target, keep)
}

func (r *Result) narrowFlowReference(expression syntax.Node, reference flowReference, target *scope, keep func(string) bool) {
	if reference.binding == nil {
		return
	}
	if reference.path == "" {
		target.narrowBinding(reference.binding, keep)
		return
	}
	member := target.narrowedType(reference)
	if member.name == "" {
		member = r.expressionType(expression, target)
	}
	if selected := flowSelection(member.name, keep); selected != "" {
		member.name = selected
		target.setNarrowedType(reference, member)
	} else if selected := flowSelection(r.Types[expression], keep); selected != "" {
		target.setNarrowedType(reference, typeMember{name: selected})
	}
}

func (r *Result) narrowInstance(left syntax.Node, class *syntax.Identifier, target *scope, truthy bool) {
	reference := r.stableFlowReference(left, truthy)
	constructor := target.lookup(class.Name)
	constructable := constructor != nil && (constructor.Kind == "class" || constructor.runtimeInstance)
	if reference.binding == nil || primitiveType(class.Name) == "" && !constructable {
		return
	}
	checked := class.Name
	assignableClass := func(source, destination string) bool {
		return r.expressionAssignable(nil, source, destination) || classAssignable(source, target, destination, target)
	}
	if !truthy {
		prior := target.narrowedType(reference)
		if prior.name == "" {
			prior = r.expressionType(left, target)
		}
		branches := prior.unionAlternatives(make(map[aliasReference]bool))
		if len(branches) > 1 {
			var remaining []typeMember
			for _, branch := range branches {
				matches := branch.name == checked || classAssignable(branch.name, branch.scope, checked, target)
				if !matches {
					remaining = append(remaining, branch)
				}
			}
			if len(remaining) != len(branches) {
				target.setNarrowedAlternatives(reference, remaining, prior.scope)
			}
		} else {
			r.narrowReference(left, target, func(member string) bool {
				return member == "any" || member == "unknown" || !assignableClass(member, checked)
			})
		}
		return
	}
	r.narrowOptionalReceivers(left, target)
	prior := target.narrowedType(reference).name
	if reference.path == "" {
		prior = target.bindingType(reference.binding)
	}
	if prior == "" {
		prior = r.Types[left]
	}
	if members := splitTypeList(prior, '|'); len(members) > 1 {
		narrowed := "never"
		for _, member := range members {
			if assignableClass(checked, member) {
				narrowed = checked
				break
			}
		}
		checked = narrowed
	}
	if reference.path == "" {
		target.narrowBindingTo(reference.binding, checked)
	} else {
		target.setNarrowedType(reference, typeMember{name: checked})
	}
}

func (s *scope) narrowBinding(binding *Binding, keep func(string) bool) {
	if binding == nil {
		return
	}
	reference := flowReference{binding: binding}
	narrowed := flowSelection(s.bindingType(binding), keep)
	if narrowed == "" {
		return
	}
	if narrowed == "object" {
		prior := s.narrowedType(reference)
		if prior.scope == nil {
			prior = binding.member
		}
		if selected := flowSelection(prior.name, keep); selected != "" && prior.scope != nil {
			prior.name = selected
			if fields, known := prior.record(make(map[aliasReference]bool)); known {
				s.setNarrowedType(reference, typeMember{name: narrowed, scope: prior.scope, shape: fields})
				return
			}
		}
	}
	s.narrowBindingTo(binding, narrowed)
}

func flowSelection(prior string, keep func(string) bool) string {
	members := splitTypeList(prior, '|')
	if member, optional := strings.CutSuffix(prior, "?"); len(members) == 1 && optional {
		members = []string{member, "undefined"}
	}
	if len(members) < 2 {
		if isNullishType(prior) && !keep(prior) {
			return "never"
		}
		return ""
	}
	var retained []string
	for _, member := range members {
		if keep(member) {
			retained = append(retained, member)
		}
	}
	if len(members) == len(retained) {
		return ""
	}
	selected := strings.Join(retained, " | ")
	if selected == "" {
		selected = "never"
	}
	return selected
}

func (s *scope) narrowBindingTo(binding *Binding, selected string) {
	s.setNarrowedType(flowReference{binding: binding}, typeMember{name: selected})
}

func optionalTypeLabel(name string) string {
	members := splitTypeList(name, '|')
	if len(members) == 2 {
		if members[0] == "undefined" {
			return members[1] + "?"
		}
		if members[1] == "undefined" {
			return members[0] + "?"
		}
	}
	return name
}
