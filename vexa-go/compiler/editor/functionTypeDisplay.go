package editor

import (
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Normalize separators in nested type text without rewriting literal values.
var typeSeparator = regexp.MustCompile("\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|`(?:\\\\.|[^`\\\\])*`|[ \\t]*[|&][ \\t]*|:[ \\t]*")

func formatMethodLabel(label string) string {
	return typeSeparator.ReplaceAllStringFunc(label, func(token string) string {
		switch separator := strings.TrimSpace(token); separator {
		case ":":
			return ": "
		case "|", "&":
			return " " + separator + " "
		}
		return token
	})
}

func formatTypeParameters(parameters []*syntax.TypeParameter) string {
	if len(parameters) == 0 {
		return ""
	}
	names := make([]string, len(parameters))
	for i, parameter := range parameters {
		names[i] = parameter.Name.Name
		if parameter.Constraint != nil {
			names[i] += " extends " + parameter.Constraint.Name
		}
	}
	return "<" + strings.Join(names, ", ") + ">"
}

func formatFunctionTypeLabel(parameters []string, result string, typeParameters ...*syntax.TypeParameter) string {
	return formatTypeParameters(typeParameters) + "(" + strings.Join(parameters, ", ") + ") => " + result
}

func (d *Document) functionHoverLabel(function *syntax.Function, result string) string {
	if binding := d.Analysis.Bindings[function.Name]; binding != nil {
		result = binding.HoverType(result)
	}
	return "function " + function.Name.Name + ": " + formatFunctionTypeLabel(
		d.parameterLabels(function.Parameters, inferredParameters), result, function.TypeParameters...)
}

func formatParameterLabel(name, annotation string, optional, rest bool) string {
	if rest {
		name = "..." + name
	} else if optional {
		name += "?"
	}
	return name + ": " + annotation
}

type parameterDisplay uint8

const (
	inferredParameters parameterDisplay = iota
	signatureParameters
	completionParameters
)

func (d *Document) parameterLabels(parameters []*syntax.Parameter, display parameterDisplay) []string {
	labels := make([]string, len(parameters))
	for i, parameter := range parameters {
		var name string
		valueType := "any"
		if id, ok := parameter.Name.(*syntax.Identifier); ok {
			name = id.Name
			binding := d.Analysis.Bindings[id]
			if parameter.TypeAnnotation != nil && (display == signatureParameters || binding == nil) {
				valueType = parameter.TypeAnnotation.Name
			} else if binding != nil {
				valueType = binding.Type
				if display == inferredParameters {
					valueType = binding.HoverType(valueType)
				} else if display == completionParameters && parameter.TypeAnnotation != nil {
					valueType = binding.CompletionParameterType()
				}
			}
		} else {
			span := LSPRange(parameter.Name)
			name = d.Source[byteOffset(d.Source, span.Start):byteOffset(d.Source, span.End)]
		}
		if display == completionParameters && parameter.TypeAnnotation == nil {
			valueType = completionType(valueType)
		}
		signature := display == signatureParameters
		optional := parameter.Optional || parameter.DefaultValue != nil
		labels[i] = formatParameterLabel(name, valueType, signature && optional, display != completionParameters && parameter.Rest)
	}
	return labels
}
