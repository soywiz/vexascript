package editor

import (
	"fmt"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type CodeLens struct {
	Range   Range           `json:"range"`
	Command CodeLensCommand `json:"command"`
}

type CodeLensCommand struct {
	Title     string `json:"title"`
	Command   string `json:"command"`
	Arguments []any  `json:"arguments"`
}

func (d *Document) ReferenceCodeLenses() []CodeLens {
	lenses := make([]CodeLens, 0)
	if d == nil || d.Program == nil || d.Analysis == nil {
		return lenses
	}
	for _, statement := range d.Program.Body {
		var name *syntax.Identifier
		switch node := statement.(type) {
		case *syntax.Variable:
			name, _ = node.Name.(*syntax.Identifier)
		case *syntax.Function:
			name = node.Name
		case *syntax.Class:
			name = node.Name
		case *syntax.Interface:
			name = node.Name
		case *syntax.TypeAlias:
			name = node.Name
		case *syntax.Enum:
			name = node.Name
		case *syntax.AnnotationStatement:
			name = node.Name
		}
		if name == nil || name.Name == "" {
			continue
		}
		span := LSPRange(name)
		references := d.References(span.Start, false)
		title := fmt.Sprintf("%d references", len(references))
		if len(references) == 1 {
			title = "1 reference"
		}
		lenses = append(lenses, CodeLens{span, CodeLensCommand{
			Title: title, Command: "vexa.showReferences", Arguments: []any{d.URI, span.Start, references},
		}})
	}
	return lenses
}
