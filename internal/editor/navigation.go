package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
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
	valueType := binding.Type
	if inferred := d.Analysis.Types[id]; inferred != "" && inferred != "any" {
		valueType = inferred
	}
	text := kind + " " + binding.Name.Name + ": " + valueType
	documentation := ""
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		text = "function " + node.Name.Name + ": (" + strings.Join(d.parameterLabels(node.Parameters), ", ") + ") => " + binding.Type
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		text = "method " + node.Name.Name + ": (" + strings.Join(d.parameterLabels(node.Parameters), ", ") + ") => " + binding.Type
	case *syntax.Class:
		documentation = readDocumentation(node.Comments)
	}
	markdown := "```typescript\n" + text + "\n```"
	if documentation != "" {
		markdown += "\n\n" + documentation
	}
	return &Hover{Markup{"markdown", markdown}, LSPRange(id)}
}

func (d *Document) parameterLabels(parameters []*syntax.Parameter) []string {
	labels := make([]string, len(parameters))
	for i, parameter := range parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok {
			labels[i] = name.Name + ": " + d.Analysis.Bindings[name].Type
		} else {
			span := LSPRange(parameter.Name)
			label := d.Source[byteOffset(d.Source, span.Start):byteOffset(d.Source, span.End)]
			labels[i] = label + ": any"
		}
	}
	return labels
}

func readDocumentation(comments []lexer.Comment) string {
	var lines []string
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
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
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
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
	selected, binding := d.callAt(p)
	if binding == nil {
		return nil
	}
	var labels []string
	var name, result, documentation string
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		name = node.Name.Name
		labels = d.parameterLabels(node.Parameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		name = node.Name.Name
		labels = d.parameterLabels(node.Parameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
	case *syntax.Class:
		name = node.Name.Name
		result = ": " + name
		for _, parameter := range node.PrimaryParameters {
			if bound := d.Analysis.Bindings[parameter.Name]; bound != nil {
				labels = append(labels, parameter.Name.Name+": "+bound.Type)
			}
		}
	default:
		return nil
	}

	active := d.activeArgument(selected.Args, p)

	parameters := make([]ParameterInformation, len(labels))
	for i, label := range labels {
		parameters[i] = ParameterInformation{label}
	}
	label := name + "(" + strings.Join(labels, ", ") + ")" + result
	return &SignatureHelp{[]Signature{{label, parameters, documentation}}, 0, min(active, max(0, len(labels)-1))}
}

func (d *Document) callAt(p Position) (*syntax.Call, *analysis.Binding) {
	if d.Analysis == nil {
		return nil, nil
	}
	var selected *syntax.Call
	for _, call := range d.Analysis.Calls {
		if LSPRange(call).contains(p) && compare(p, LSPRange(call.Callee).End) > 0 &&
			(selected == nil || call.Range.Start.Offset >= selected.Range.Start.Offset) {
			selected = call
		}
	}
	if selected == nil {
		return nil, nil
	}
	var id *syntax.Identifier
	switch callee := selected.Callee.(type) {
	case *syntax.Identifier:
		id = callee
	case *syntax.Member:
		id, _ = callee.Property.(*syntax.Identifier)
	}
	return selected, d.Analysis.Bindings[id]
}

func (d *Document) activeArgument(arguments []syntax.Node, p Position) int {
	offset := byteOffset(d.Source, p)
	active := 0
	for i := 1; i < len(arguments); i++ {
		previous := byteOffset(d.Source, LSPRange(arguments[i-1]).End)
		start := byteOffset(d.Source, LSPRange(arguments[i]).Start)
		if offset >= start {
			active = i
			continue
		}
		if previous <= offset {
			tokens, err := lexer.Tokenize(d.Source[previous:offset], lexer.Options{})
			if err == nil && len(tokens) == 2 && tokens[0].Kind == lexer.Symbol && tokens[0].Value.String() == "," {
				active = i
			}
		}
		break
	}
	return active
}
