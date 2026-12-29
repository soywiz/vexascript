package editor

import (
	"sort"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type InlayHint struct {
	Position Position `json:"position"`
	Label    string   `json:"label"`
	Kind     int      `json:"kind"`
}

func (d *Document) InlayHints(selection Range, showTypes, showParameters bool) []InlayHint {
	hints := make([]InlayHint, 0)
	if d == nil || d.Analysis == nil || !showTypes && !showParameters {
		return hints
	}
	add := func(position lexer.Position, label string, kind int) {
		point := Position{position.Line, position.Column}
		if selection.contains(point) {
			hints = append(hints, InlayHint{point, label, kind})
		}
	}
	var tokens []lexer.Token
	if showTypes {
		tokens, _ = lexer.Tokenize(d.Source, d.lexerOptions())
	}
	pushType := func(position lexer.Position, valueType string) {
		if valueType != "" && valueType != "any" && valueType != "unknown" {
			add(position, ": "+valueType, 1)
		}
	}
	pushSignature := func(name *syntax.Identifier, parameters []*syntax.Parameter, annotation *syntax.Identifier, body *syntax.Block, async bool) {
		for _, parameter := range parameters {
			if parameter.TypeAnnotation == nil {
				pushType(parameter.Name.Location().End, d.Analysis.Types[parameter.DefaultValue])
			}
		}
		if annotation == nil {
			if returned := d.Analysis.InferredReturnType(body, false); returned != "" {
				if async {
					returned = "Promise<" + returned + ">"
				}
				point := name.Range.End
				start := body.Range.Start.Offset
				index := sort.Search(len(tokens), func(i int) bool { return tokens[i].Range.Start.Offset >= start })
				for i := index - 1; i >= 0 && tokens[i].Range.Start.Offset >= point.Offset; i-- {
					if token := tokens[i]; token.Kind == lexer.Symbol && token.Value.String() == ")" {
						point = token.Range.End
						break
					}
				}
				pushType(point, returned)
			}
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		switch n := node.(type) {
		case *syntax.Arrow, *syntax.FunctionValue, *syntax.AnnotationStatement:
			return false
		case *syntax.Variable:
			if showTypes && len(n.Declarations) == 0 && n.TypeAnnotation == nil {
				pushType(n.Name.Location().End, d.Analysis.InlayValueType(n.Initializer))
			}
		case *syntax.Function:
			if showTypes && !n.Declared && !n.MissingBody {
				pushSignature(n.Name, n.Parameters, n.ReturnType, n.Body, n.Async)
			}
		case *syntax.Method:
			if showTypes {
				pushSignature(n.Name, n.Parameters, n.ReturnType, n.Body, n.Async)
			}
		}
		return true
	}, func(node syntax.Node) {
		if !showParameters {
			return
		}
		var arguments []syntax.Node
		var names []string
		switch n := node.(type) {
		case *syntax.Call:
			arguments = n.Args
			names = d.Analysis.CallHintParameters(n)
		case *syntax.New:
			arguments = n.Args
			names = d.Analysis.ConstructorHintParameters(n)
		default:
			return
		}
		position := 0
		for _, argument := range arguments {
			if _, named := argument.(*syntax.NamedArgument); named {
				continue
			}
			if position < len(names) && names[position] != "" {
				add(argument.Location().Start, names[position]+": ", 2)
			}
			position++
		}
	})
	return hints
}
