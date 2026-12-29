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

func formatFunctionTypeLabel(parameters []string, result string) string {
	return "(" + strings.Join(parameters, ", ") + ") => " + result
}

func formatParameterLabel(name, annotation string, optional, rest bool) string {
	if rest {
		name = "..." + name
	} else if optional {
		name += "?"
	}
	return name + ": " + annotation
}

func constructorParameterLabel(name string, annotation *syntax.Identifier, optional, rest bool) string {
	typeName := "unknown"
	if annotation != nil {
		typeName = annotation.Name
	}
	return formatParameterLabel(name, typeName, optional, rest)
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
				if display == completionParameters && parameter.TypeAnnotation != nil {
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
		labels[i] = formatParameterLabel(name, valueType, signature && optional, signature && parameter.Rest)
	}
	return labels
}
