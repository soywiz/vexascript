package analysis

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

type yieldInference struct {
	binding *Binding
	async   bool
	yields  []yieldValue
}

type yieldValue struct {
	expression syntax.Node
	typeName   string
	iterator   bool
	delegate   *Binding
}

type yieldValidation struct {
	yieldValue
	expected string
	scope    *scope
}

func (value yieldValue) elementType() string {
	if !value.iterator {
		return value.typeName
	}
	name := value.typeName
	if value.delegate != nil {
		name = value.delegate.Type
	}
	element, _ := iterableElement(name)
	if value.delegate != nil && element == "any" {
		return ""
	}
	return element
}

func (inference *yieldInference) update() bool {
	var elements []string
	for _, yielded := range inference.yields {
		if element := yielded.elementType(); element != "" && element != "unknown" {
			elements = append(elements, element)
		}
	}
	if len(elements) == 0 {
		return false
	}
	wrapped := callableResult(joinedTypeUnion(elements), inference.async, true)
	if inference.binding.Type == wrapped {
		return false
	}
	inference.binding.Type = wrapped
	return true
}

func (r *Result) observeYield(expression *syntax.Unary, actual string, local *scope) {
	if local.returns.yield == nil && local.returns.yieldType == "" {
		return
	}
	value := yieldValue{expression: expression.Argument, typeName: actual, iterator: expression.Operator == "yield*"}
	if value.iterator {
		if call, ok := expression.Argument.(*syntax.Call); ok {
			if identifier, ok := call.Callee.(*syntax.Identifier); ok {
				if binding := r.Bindings[identifier]; binding != nil && !binding.overloaded {
					if function, ok := binding.Declaration.(*syntax.Function); ok && function.Generator && function.ReturnType == nil {
						value.delegate = binding
					}
				}
			}
		}
	}
	if inference := local.returns.yield; inference != nil {
		inference.yields = append(inference.yields, value)
	}
	if expected := local.returns.yieldType; expected != "" {
		r.pendingYields = append(r.pendingYields, yieldValidation{value, expected, local})
	}
}

func (r *Result) resolveGeneratorTypes() {
	// Delegations may refer to a later declaration or form a recursive group.
	for range len(r.generators) {
		changed := false
		for _, inference := range r.generators {
			changed = inference.update() || changed
		}
		if !changed {
			break
		}
	}
	for _, validation := range r.pendingYields {
		actual := validation.elementType()
		if actual != "" && actual != "unknown" {
			var expression syntax.Node
			if !validation.iterator {
				expression = validation.expression
			}
			if !r.expressionAssignableIn(expression, actual, validation.expected, validation.scope, validation.scope) {
				r.addIssue(validation.expression, CodeTypeMismatch, "Type '%s' is not assignable to type '%s'", actual, validation.expected)
			}
		}
	}
}
