package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type returnContract struct {
	contextual typeMember
	declared   string
	value      string
	label      string
	async      bool
	inferred   *returnInference
	yield      *yieldInference
	yieldType  string
}

type returnInference struct {
	values      []string
	resultShape *typeShape
	hasValue    bool
}

// Methods on a receiver have their own namespace. Infer the body once
// and write the result back to the declaration that owns the signature.
func (r *Result) inferFunctionResult(node *syntax.Function, local *scope) *string {
	if node.ReturnType != nil || node.Declared || node.MissingBody {
		return nil
	}
	if binding := r.Bindings[node.Name]; binding != nil && !binding.overloaded {
		if node.Generator {
			local.returns.yield = &yieldInference{binding: binding, async: node.Async || node.Sync}
			return nil
		}
		local.returns.inferred = &returnInference{}
		return &binding.Type
	}
	if node.ReceiverType != nil && node.Operator == "" && !node.Generator {
		for _, extension := range r.ExportedExtensions[node.Name.Name] {
			if extension.Declaration == node {
				local.returns.inferred = &returnInference{}
				return &extension.Type
			}
		}
	}
	return nil
}

func (inference *returnInference) result(async bool) string {
	if len(inference.values) == 0 {
		return callableResult("void", async, false)
	}
	result := joinedTypeUnion(inference.values)
	if slices.Contains(inference.values, "any") {
		result = "any"
	}
	if async {
		result = awaitedUtilityType(result)
	}
	return callableResult(result, async, false)
}

func (r *Result) returnValueType(expression syntax.Node, actual, expected string) string {
	switch expression := expression.(type) {
	case nil:
		return "undefined"
	case *syntax.Array:
		elements, _ := tupleElements(expected)
		values := make([]string, len(expression.Elements))
		for i, element := range expression.Elements {
			if _, spread := element.(*syntax.Spread); spread {
				return actual
			}
			var target string
			if i < len(elements) {
				target = elements[i]
			}
			values[i] = r.returnValueType(element, r.Types[element], target)
		}
		return "[" + strings.Join(values, ", ") + "]"
	default:
		// Contextual tuple elements can keep a matching literal even when
		// another element causes the entire return to be rejected.
		if expected != "" && dependsOnLiteral(expected) && r.expressionAssignable(expression, actual, expected) {
			return argumentLiteralName(r.literalSource(expression), actual)
		}
		if member := r.typeMembers[expression]; member.scope != nil && member.name != "" {
			return member.resolvedName(make(map[aliasReference]bool))
		}
		if actual == "" {
			return "unknown"
		}
		return actual
	}
}

func checkedReturnType(name string) bool {
	name = unparenthesizedType(strings.TrimSuffix(name, "?"))
	for _, member := range splitTypeList(name, '|') {
		member = unparenthesizedType(member)
		if element, _, array := arrayType(member); array {
			if !checkedReturnType(element) {
				return false
			}
			continue
		}
		if elements, tuple := tupleElements(member); tuple {
			for _, element := range elements {
				if !checkedReturnType(element) {
					return false
				}
			}
			continue
		}
		switch member {
		case "void", "undefined", "null", "never", "int", "number", "bigint", "long", "string", "boolean":
		default:
			if _, literal := literalPrimitive(member); !literal {
				return false
			}
		}
	}
	return true
}

func (r *Result) callableBody(body *syntax.Block, name syntax.Node, annotation *syntax.Identifier, local *scope, async, generator, declared bool) {
	local.control.generator = generator
	local.control.async = async
	if !r.skipTypeChecks && annotation != nil && generator && !declared {
		expected := local.annotationType(annotation, "unknown")
		wrapped := callableResult(expected, async, true)
		if wrapped == expected {
			if element, _ := iterableElement(wrapped); element != "" {
				expected = element
			} else {
				expected = "unknown"
			}
		}
		if expected != "unknown" {
			local.returns.yieldType = expected
		}
	}
	if !r.skipTypeChecks && annotation != nil && !generator && !declared {
		result := local.annotationType(annotation, "any")
		if predicateResult(result) != "" {
			result = "boolean"
		}
		value := result
		if async {
			value = awaitedType(result)
		}
		_, _, array := arrayType(value)
		label, named := (typeMember{name: annotation.Name, scope: local}).namespaceAliasLabel()
		if checkedReturnType(value) || array || named && primitiveAssignmentType(value) {
			local.returns = returnContract{declared: result, value: value, label: label, async: async}
		}
		contextual := annotation.Name
		if async {
			contextual = awaitedType(contextual)
		}
		local.returns.contextual = typeMember{name: contextual, scope: local}
	}
	if body == nil {
		return
	}
	r.trackScope(body, local)
	r.statements(body.Body, local)
	if local.returns.required() && !r.statementsExit(body.Body, false) {
		r.addIssue(name, CodeNotAllCodePathsReturn, "Not all code paths return a value")
	}
}

func (r *Result) canUseCallableSignature(body *syntax.Block, contract returnContract) bool {
	if !r.exportTypesOnly || contract.inferred != nil || contract.yield != nil {
		return false
	}
	// Bodies may contribute shared declarations, import value types or runtime
	// warnings even when their return types are known.
	local := true
	syntax.WalkNodes(body, func(node syntax.Node) bool {
		if !local {
			return false
		}
		switch node := node.(type) {
		case *syntax.Class, *syntax.Enum, *syntax.Interface, *syntax.Namespace, *syntax.Import, *syntax.AnnotationStatement:
			local = false
		case *syntax.Function:
			local = node.ReceiverType == nil
		case *syntax.Variable:
			local = node.ReceiverType == nil
		case *syntax.Call:
			local = !node.DynamicImport()
		case *syntax.Identifier:
			local = !strings.Contains(node.Name, "typeof ") && !strings.Contains(node.Name, "import(")
		case *syntax.Binary:
			left, _ := integerDivisionLiterals(node)
			local = left == nil
		}
		return local
	}, nil)
	return local
}

func (contract returnContract) required() bool {
	if contract.value == "" || strings.HasSuffix(contract.value, "?") {
		return false
	}
	for _, member := range splitTypeList(contract.value, '|') {
		if member == "void" || member == "undefined" {
			return false
		}
	}
	return true
}

func (r *Result) visitReturn(statement *syntax.Expression, s *scope) {
	r.checkReturnContext(statement, s)
	var expected typeMember
	if objectLiteralForExpression(statement.Expression) != nil {
		expected = s.returns.contextual
	}
	actual := r.expressionInContext(statement.Expression, s, true, expected)
	r.checkReturn(statement, actual, s.returns)
}

func (r *Result) checkReturn(statement *syntax.Expression, actual string, contract returnContract) {
	if inference := contract.inferred; inference != nil {
		name := r.returnValueType(statement.Expression, actual, "")
		inference.values = append(inference.values, name)
		// Preserve field declaration scopes for a single inferred object result.
		// Other return paths may be nullish guards. Distinct values need the full union.
		if name != "undefined" && name != "null" && name != "never" {
			if inference.hasValue {
				inference.resultShape = nil
			} else {
				inference.resultShape = r.typeMembers[statement.Expression].shape
			}
			inference.hasValue = true
		}
	}
	r.checkReturnValue(statement, statement.Expression, actual, contract)
}

func (r *Result) checkReturnValue(location, expression syntax.Node, actual string, contract returnContract) {
	if contract.value == "" {
		return
	}
	if expression == nil {
		if contract.required() {
			r.addIssue(location, CodeReturnValueRequired, "A function whose declared return type is neither 'undefined' nor 'void' must return a value")
		}
		return
	}
	// Const assertions preserve a narrower literal on the expression member.
	if name := r.typeMembers[expression].name; name != "" && name != actual {
		if _, literal := literalPrimitive(name); literal {
			actual = name
		}
	}
	if actual == "never" || actual == "unknown" || assignable(actual, contract.declared) ||
		r.expressionAssignable(expression, actual, contract.value) {
		return
	}
	if contract.async && r.expressionAssignable(nil, awaitedUtilityType(actual), contract.value) {
		return
	}
	if _, tuple := tupleElements(strings.TrimSuffix(contract.value, "?")); tuple {
		if _, literal := expression.(*syntax.Array); literal {
			actual = r.returnValueType(expression, actual, contract.value)
		}
	}
	for _, member := range splitTypeList(awaitedUtilityType(actual), '|') {
		if !checkedReturnType(member) && member != "object" && member != "null" &&
			r.classes[member].Declaration == nil && r.Interfaces[member] == nil {
			return
		}
	}
	label := optionalTypeLabel(contract.declared)
	if contract.label != "" {
		label = contract.label
	}
	actual = r.typeMembers[expression].diagnosticLabel(actual)
	r.addIssue(location, CodeReturnTypeMismatch, "Type '%s' is not assignable to return type '%s'", actual, label)
}
