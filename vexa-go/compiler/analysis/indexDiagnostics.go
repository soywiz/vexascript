package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func extensionReceiverBase(receiver string) string {
	if strings.HasSuffix(receiver, "[]") {
		return "Array"
	}
	base, _, _ := strings.Cut(receiver, "<")
	return base
}

func (r *Result) specializeIndexOperator(extension Extension, receiver string) Extension {
	base, arguments := typeReference(receiver)
	class := r.classes[base].Declaration
	if base != extension.Receiver || class == nil || len(arguments) == 0 {
		return extension
	}
	types := make(map[string]string, len(arguments))
	for i, argument := range arguments[:min(len(arguments), len(class.TypeParameters))] {
		types[class.TypeParameters[i].Name.Name] = argument
	}
	extension.Argument = substituteTypeNames(extension.Argument, types)
	extension.Type = substituteTypeNames(extension.Type, types)
	return extension
}

func (r *Result) indexOperatorMismatch(member *syntax.Member, receiver, operator, value string) bool {
	if r.skipTypeChecks || member.Optional {
		return false
	}
	base := extensionReceiverBase(receiver)
	if class := r.classes[base].Declaration; class != nil && len(class.TypeParameters) != 0 && !strings.Contains(receiver, "<") {
		return false
	}
	for checked := 0; base != "" && checked <= len(r.classes); checked++ {
		if len(r.extensions[base+".operator"+operator]) != 0 {
			r.reportMissingIndexOverload(member, receiver, operator, value)
			return true
		}
		base = r.classes[base].Parent
	}
	return false
}

func (r *Result) reportMissingIndexOverload(member *syntax.Member, receiver, operator, value string) {
	types := []string{receiver}
	if value != "" {
		types = append(types, value)
	}
	for _, index := range member.Indices() {
		types = append(types, r.Types[index])
	}
	for i, name := range types {
		if name == "" || name == "any" || name == "unknown" {
			return
		}
		types[i] = "'" + optionalTypeLabel(name) + "'"
	}
	tail := types[len(types)-1]
	joined := types[0] + " and " + tail
	code := CodeOperatorNotDefined
	if len(types) > 2 {
		joined = strings.Join(types[:len(types)-1], ", ") + ", and " + tail
		code = CodeSemanticError
	}
	r.addIssue(member, code, "Operator '%s' is not defined for types %s", operator, joined)
}
