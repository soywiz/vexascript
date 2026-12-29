package editor

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

type CallHierarchyItem struct {
	Name           string `json:"name"`
	Kind           int    `json:"kind"`
	URI            string `json:"uri"`
	Range          Range  `json:"range"`
	SelectionRange Range  `json:"selectionRange"`
}

type HierarchyCall struct {
	From       *CallHierarchyItem `json:"from,omitempty"`
	To         *CallHierarchyItem `json:"to,omitempty"`
	FromRanges []Range            `json:"fromRanges"`
}

type hierarchyDeclaration struct {
	item CallHierarchyItem
	node syntax.Node
}

func (d *Document) hierarchyDeclarations() []hierarchyDeclaration {
	if d == nil || d.Program == nil {
		return nil
	}
	var declarations []hierarchyDeclaration
	syntax.Walk(d.Program, func(node syntax.Node) {
		var name *syntax.Identifier
		switch n := node.(type) {
		case *syntax.Function:
			name = n.Name
		case *syntax.Method:
			name = n.Name
		}
		if name != nil && name.Name != "" {
			item := CallHierarchyItem{name.Name, 12, d.URI, LSPRange(node), LSPRange(name)}
			declarations = append(declarations, hierarchyDeclaration{item, node})
		}
	})
	return declarations
}

func (d *Document) PrepareCallHierarchy(point Position) []CallHierarchyItem {
	for _, declaration := range d.hierarchyDeclarations() {
		if declaration.item.Range.contains(point) {
			return []CallHierarchyItem{declaration.item}
		}
	}
	return nil
}

func (d *Document) IncomingCalls(item CallHierarchyItem) []HierarchyCall {
	calls := make([]HierarchyCall, 0)
	for _, declaration := range d.hierarchyDeclarations() {
		var ranges []Range
		visitCalls(declaration.node, func(name string, span Range) {
			if name == item.Name {
				ranges = append(ranges, span)
			}
		})
		if len(ranges) > 0 {
			calls = append(calls, HierarchyCall{From: &declaration.item, FromRanges: ranges})
		}
	}
	return calls
}

func (d *Document) OutgoingCalls(item CallHierarchyItem) []HierarchyCall {
	calls := make([]HierarchyCall, 0)
	declarations := d.hierarchyDeclarations()
	var source syntax.Node
	for _, declaration := range declarations {
		if declaration.item.Name == item.Name && declaration.item.Range == item.Range {
			source = declaration.node
		}
	}
	if source == nil {
		return calls
	}
	visitCalls(source, func(name string, span Range) {
		for _, declaration := range declarations {
			if declaration.item.Name == name {
				calls = append(calls, HierarchyCall{To: &declaration.item, FromRanges: []Range{span}})
				return
			}
		}
	})
	return calls
}

func visitCalls(node syntax.Node, visit func(string, Range)) {
	syntax.Walk(node, func(node syntax.Node) {
		if call, ok := node.(*syntax.Call); ok {
			if callee, ok := call.Callee.(*syntax.Identifier); ok && callee.Name != "" {
				visit(callee.Name, LSPRange(callee))
			}
		}
	})
}
