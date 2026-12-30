package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// WalkNodes skips metadata. Visit annotations explicitly so calls in their
// arguments participate in the same innermost-node search as regular calls.
func (d *Document) walkAtWithAnnotations(position Position, visit func(syntax.Node)) {
	var enter func(syntax.Node) bool
	enter = func(node syntax.Node) bool {
		if !LSPRange(node).contains(position) {
			return false
		}
		visit(node)
		if annotated, ok := node.(interface{ Metadata() *syntax.Base }); ok {
			if metadata := annotated.Metadata().AnnotationMetadata; metadata != nil {
				for _, app := range metadata.Annotations {
					syntax.WalkNodes(app, enter, nil)
				}
			}
		}
		return true
	}
	syntax.WalkNodes(d.Program, enter, nil)
}
