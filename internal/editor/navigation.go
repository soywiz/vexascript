package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type Markup struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type Hover struct {
	Contents Markup `json:"contents"`
	Range    Range  `json:"range"`
}

type ParameterInformation struct {
	Label string `json:"label"`
}

type Signature struct {
	Label         string                 `json:"label"`
	Parameters    []ParameterInformation `json:"parameters"`
	Documentation string                 `json:"documentation,omitempty"`
}

type SignatureHelp struct {
	Signatures      []Signature `json:"signatures"`
	ActiveSignature int         `json:"activeSignature"`
	ActiveParameter int         `json:"activeParameter"`
}

func (d *Document) Hover(p Position) *Hover {
	binding, id := d.bindingAt(p)
	if binding == nil {
		return nil
	}
	kind := binding.Kind
	if kind == "val" {
		kind = "const"
	}
	text := kind + " " + binding.Name.Name + ": " + binding.Type
	documentation := ""
	if function, ok := binding.Declaration.(*syntax.Function); ok {
		text = "function " + function.Name.Name + ": (" + strings.Join(d.parameterLabels(function), ", ") + ") => " + binding.Type
		documentation = functionDocumentation(function)
	}
	markdown := "```typescript\n" + text + "\n```"
	if documentation != "" {
		markdown += "\n\n" + documentation
	}
	return &Hover{Markup{"markdown", markdown}, LSPRange(id)}
}

func (d *Document) parameterLabels(function *syntax.Function) []string {
	labels := make([]string, len(function.Parameters))
	for i, parameter := range function.Parameters {
		labels[i] = parameter.Name.Name + ": " + d.Analysis.Bindings[parameter.Name].Type
	}
	return labels
}

func functionDocumentation(function *syntax.Function) string {
	var lines []string
	for i := len(function.Comments) - 1; i >= 0; i-- {
		comment := function.Comments[i].Value.String()
		if strings.HasPrefix(comment, "///") {
			lines = append(lines, strings.TrimSpace(strings.TrimPrefix(comment, "///")))
		} else if len(lines) > 0 {
			break
		}
	}
	slices.Reverse(lines)
	if len(lines) > 0 {
		return strings.TrimSpace(strings.Join(lines, "\n"))
	}
	for i := len(function.Comments) - 1; i >= 0; i-- {
		comment := function.Comments[i].Value.String()
		if strings.HasPrefix(comment, "/**") {
			raw := strings.TrimSuffix(strings.TrimPrefix(comment, "/**"), "*/")
			lines := strings.Split(raw, "\n")
			for i, line := range lines {
				lines[i] = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
			}
			return strings.TrimSpace(strings.Join(lines, "\n"))
		}
	}
	return ""
}

func (d *Document) SignatureHelp(p Position) *SignatureHelp {
	if d.Analysis == nil {
		return nil
	}
	var selected *syntax.Call
	for _, call := range d.Analysis.Calls {
		if LSPRange(call).contains(p) && compare(p, LSPRange(call.Callee).End) > 0 &&
			(selected == nil || call.Range.Start.Offset >= selected.Range.Start.Offset) {
			selected = call
		}
	}
	if selected == nil {
		return nil
	}
	id, ok := selected.Callee.(*syntax.Identifier)
	if !ok {
		return nil
	}
	binding := d.Analysis.Bindings[id]
	if binding == nil {
		return nil
	}
	function, ok := binding.Declaration.(*syntax.Function)
	if !ok {
		return nil
	}
	active := 0
	for i, argument := range selected.Args {
		if compare(p, LSPRange(argument).Start) >= 0 {
			active = i
		}
	}

	labels := d.parameterLabels(function)
	parameters := make([]ParameterInformation, len(labels))
	for i, label := range labels {
		parameters[i] = ParameterInformation{label}
	}
	label := function.Name.Name + "(" + strings.Join(labels, ", ") + ")"
	if function.ReturnType != nil {
		label += ": " + function.ReturnType.Name
	}
	return &SignatureHelp{[]Signature{{label, parameters, functionDocumentation(function)}}, 0, min(active, max(0, len(labels)-1))}
}
