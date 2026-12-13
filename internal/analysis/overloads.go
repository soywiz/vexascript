package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type Overload struct {
	Function    *syntax.Function
	RuntimeName string
	Type        string
}

type OverloadImport struct {
	Exported string
	Local    string
}

func (r *Result) declareOverloads(body []syntax.Node, s *scope) {
	groups := make(map[string][]*syntax.Function)
	for _, statement := range body {
		if fn, ok := declaration(statement).(*syntax.Function); ok && fn.ReceiverType == nil &&
			!fn.Declared && !fn.MissingBody {
			groups[fn.Name.Name] = append(groups[fn.Name.Name], fn)
		}
	}
	for name, functions := range groups {
		if len(functions) < 2 {
			continue
		}
		binding := s.names[name]
		for _, fn := range functions {
			runtime := fn.OverloadName(name)
			r.OverloadedFunctions[fn] = runtime
			result := s.annotationType(fn.ReturnType, "any")
			r.overloads[binding] = append(r.overloads[binding], Overload{
				Function: fn, RuntimeName: runtime, Type: callableResult(result, fn.Async || fn.Sync, fn.Generator),
			})
		}
	}
}

func (r *Result) bindOverloadImport(binding *Binding, overloads []Overload) {
	for _, overload := range overloads {
		local := overload.Function.OverloadName(binding.Name.Name)
		r.ImportedOverloads[binding.Name] = append(r.ImportedOverloads[binding.Name], OverloadImport{overload.RuntimeName, local})
		overload.RuntimeName = local
		r.overloads[binding] = append(r.overloads[binding], overload)
	}
}

func (r *Result) resolveOverload(binding *Binding, args []syntax.Node) (Overload, bool) {
	var fallback Overload
	for _, overload := range r.overloads[binding] {
		parameters := overload.Function.Parameters
		if len(parameters) == len(args) && fallback.Function == nil {
			fallback = overload
		}
		required := 0
		rest := false
		for _, parameter := range parameters {
			if parameter.Rest {
				rest = true
			} else if !parameter.Optional && parameter.DefaultValue == nil {
				required++
			}
		}
		if len(args) < required || !rest && len(args) > len(parameters) {
			continue
		}
		if r.matchesOverload(parameters, args) {
			return overload, true
		}
	}
	return fallback, fallback.Function != nil
}

func (r *Result) matchesOverload(parameters []*syntax.Parameter, args []syntax.Node) bool {
	position := 0
	for _, argument := range args {
		index := position
		if named, ok := argument.(*syntax.NamedArgument); ok {
			index = -1
			for i, parameter := range parameters {
				if name, ok := parameter.Name.(*syntax.Identifier); ok && name.Name == named.Name.Name {
					index = i
					break
				}
			}
		} else {
			position++
		}
		if index < 0 {
			return false
		}
		parameter := parameters[min(index, len(parameters)-1)]
		expected := typeName(parameter.TypeAnnotation, "any")
		if parameter.Rest {
			expected = strings.TrimSuffix(expected, "[]")
		}
		if !assignable(r.Types[argument], expected) {
			return false
		}
	}
	return true
}

func (r *Result) selectedAmbientOverload(call *syntax.Call, caller *scope) (*syntax.Function, *scope) {
	imported, owner := r.importedCalleeType(call.Callee, caller)
	if owner == nil || len(imported.AmbientSignatures) < 2 {
		return nil, nil
	}
	origin := owner.importScope(imported)
	for _, candidate := range imported.AmbientSignatures {
		if len(candidate.TypeParameters) == 0 && r.matchesAmbientOverload(candidate.Parameters, call.Args, caller, origin) {
			return candidate, origin
		}
	}
	return nil, nil
}

func (r *Result) matchesAmbientOverload(parameters []*syntax.Parameter, args []syntax.Node, caller, origin *scope) bool {
	for index, parameter := range parameters {
		if index >= len(args) && !parameter.Rest && !omittableParameter(parameter, origin) {
			return false
		}
	}
	for index, argument := range args {
		parameter := callParameter(parameters, argument, index)
		if parameter == nil {
			return false
		}
		if named, ok := argument.(*syntax.NamedArgument); ok {
			argument = named.Value
		}
		expected := typeName(parameter.TypeAnnotation, "any")
		if parameter.Rest {
			expected = strings.TrimSuffix(expected, "[]")
		}
		if !r.annotatedAssignable(argument, r.Types[argument], caller, (typeMember{name: expected, scope: origin}).comparisonType()) {
			return false
		}
	}
	return true
}
