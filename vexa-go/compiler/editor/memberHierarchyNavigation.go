package editor

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type methodType struct {
	path          string
	name          string
	interfaceType bool
	members       []syntax.Node
	base          *syntax.Identifier
	interfaces    []*syntax.Identifier
}

type methodDeclaration struct {
	owner *methodType
	name  *syntax.Identifier
}

func (m methodDeclaration) location() Location {
	return Location{URI(m.owner.path), LSPRange(m.name)}
}

func methodName(node syntax.Node) *syntax.Identifier {
	switch member := node.(type) {
	case *syntax.Method:
		return member.Name
	case *syntax.InterfaceMethod:
		return member.Name
	}
	return nil
}

// Definition supports the distinct LSP behavior for declaration lookup and
// navigation from the root of a method hierarchy.
func (w Workspace) Definition(doc *Document, pos Position, overridingTargets bool) any {
	hierarchy := newMethodHierarchy(w, doc)
	selected := hierarchy.selectedDeclaration(doc, pos)
	if selected.name != nil {
		inherited := hierarchy.inherited(selected)
		if len(inherited) > 0 {
			return inherited[0].location()
		}
		location := selected.location()
		if overridingTargets {
			targets := hierarchy.implementations(selected)
			targets = slices.DeleteFunc(targets, func(candidate Location) bool { return candidate == location })
			if len(targets) > 0 {
				return targets
			}
		}
		return location
	}
	if selected := hierarchy.memberAccess(doc, pos); selected.name != nil {
		return selected.location()
	}
	return w.SymbolDefinition(doc, pos)
}

func (w Workspace) Implementations(doc *Document, pos Position) []Location {
	if doc == nil || doc.Program == nil {
		return []Location{}
	}
	hierarchy := newMethodHierarchy(w, doc)
	if selected := hierarchy.selectedDeclaration(doc, pos); selected.name != nil {
		if inherited := hierarchy.inherited(selected); len(inherited) > 0 {
			selected = inherited[0]
		}
		return hierarchy.implementations(selected)
	}
	if selected := hierarchy.memberAccess(doc, pos); selected.name != nil {
		return hierarchy.implementations(selected)
	}
	if definition := w.SymbolDefinition(doc, pos); definition != nil {
		return []Location{*definition}
	}
	return []Location{}
}

type methodHierarchy struct {
	workspace Workspace
	path      string
	documents map[string]*Document
	types     map[string][]*methodType
}

func newMethodHierarchy(workspace Workspace, doc *Document) *methodHierarchy {
	path, _ := FilePath(doc.URI)
	return &methodHierarchy{workspace, path, map[string]*Document{path: doc}, make(map[string][]*methodType)}
}

func (h *methodHierarchy) document(path string) *Document {
	return h.matchingDocument(path, "")
}

func (h *methodHierarchy) matchingDocument(path, requiredName string) *Document {
	if doc, ok := h.documents[path]; ok {
		return doc
	}
	doc := h.workspace.matchingDocument(path, requiredName, false)
	// A file without an override can still be an intermediate base class.
	if doc != nil || requiredName == "" {
		h.documents[path] = doc
	}
	return doc
}

func (h *methodHierarchy) declaredTypes(path string) []*methodType {
	if result, cached := h.types[path]; cached {
		return result
	}
	var result []*methodType
	if doc := h.document(path); doc != nil && doc.Program != nil {
		for _, node := range doc.Program.Body {
			if exported, ok := node.(*syntax.Export); ok {
				node = exported.Declaration
			}
			switch declaration := node.(type) {
			case *syntax.Class:
				result = append(result, &methodType{path, declaration.Name.Name, false, declaration.Members,
					declaration.ExtendsType, declaration.ImplementsTypes})
			case *syntax.Interface:
				result = append(result, &methodType{path, declaration.Name.Name, true, declaration.Members,
					nil, declaration.ExtendsTypes})
			}
		}
	}
	h.types[path] = result
	return result
}

func (h *methodHierarchy) selectedDeclaration(doc *Document, pos Position) methodDeclaration {
	path, ok := FilePath(doc.URI)
	if !ok {
		return methodDeclaration{}
	}
	for _, owner := range h.declaredTypes(path) {
		for _, member := range owner.members {
			if name := methodName(member); name != nil && LSPRange(name).contains(pos) {
				return methodDeclaration{owner, name}
			}
		}
	}
	return methodDeclaration{}
}

func (h *methodHierarchy) memberAccess(doc *Document, pos Position) methodDeclaration {
	if doc.Analysis == nil || h.path == "" {
		return methodDeclaration{}
	}
	var selected methodDeclaration
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if selected.name != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if member, ok := node.(*syntax.Member); ok && !member.Computed {
			if name, ok := member.Property.(*syntax.Identifier); ok && LSPRange(name).contains(pos) {
				receiverType := doc.Analysis.TextualType(member.Object)
				for _, asInterface := range []bool{false, true} {
					owner := h.resolveType(h.path, receiverType, asInterface)
					selected = h.nearest(owner, name.Name, make(map[*methodType]bool))
					if selected.name != nil {
						break
					}
				}
			}
		}
		return true
	}, nil)
	return selected
}

func (h *methodHierarchy) resolveType(path, typeName string, asInterface bool) *methodType {
	name, _, _ := strings.Cut(typeName, "<")
	for _, owner := range h.declaredTypes(path) {
		if owner.name == name && owner.interfaceType == asInterface {
			return owner
		}
	}
	doc := h.document(path)
	if doc == nil || doc.Program == nil || name == "" {
		return nil
	}
	for _, statement := range doc.Program.Body {
		declaration, ok := statement.(*syntax.Import)
		if !ok {
			continue
		}
		for _, binding := range declaration.Specifiers {
			if binding.BoundName().Name != name {
				continue
			}
			target, err := modulegraph.Resolve(path, declaration.Path())
			if err != nil || target == "" {
				return nil
			}
			for _, owner := range h.declaredTypes(target) {
				if owner.name == binding.Imported.Name && owner.interfaceType == asInterface {
					return owner
				}
			}
		}
	}
	return nil
}

func (owner *methodType) method(name string) methodDeclaration {
	for _, member := range owner.members {
		if id := methodName(member); id != nil && id.Name == name {
			return methodDeclaration{owner, id}
		}
	}
	return methodDeclaration{}
}

func (h *methodHierarchy) nearest(owner *methodType, name string, seen map[*methodType]bool) methodDeclaration {
	if owner == nil || seen[owner] {
		return methodDeclaration{}
	}
	seen[owner] = true
	if method := owner.method(name); method.name != nil {
		return method
	}
	if owner.base != nil {
		return h.nearest(h.resolveType(owner.path, owner.base.Name, false), name, seen)
	}
	if owner.interfaceType {
		for _, parent := range owner.interfaces {
			if method := h.nearest(h.resolveType(owner.path, parent.Name, true), name, seen); method.name != nil {
				return method
			}
		}
	}
	return methodDeclaration{}
}

func (h *methodHierarchy) inherited(method methodDeclaration) []methodDeclaration {
	var inherited []methodDeclaration
	add := func(name string, asInterface bool) {
		parent := h.resolveType(method.owner.path, name, asInterface)
		nearest := h.nearest(parent, method.name.Name, map[*methodType]bool{method.owner: true})
		if nearest.name != nil {
			inherited = append(inherited, nearest)
		}
	}
	if method.owner.base != nil {
		add(method.owner.base.Name, false)
	}
	for _, parent := range method.owner.interfaces {
		add(parent.Name, true)
	}
	return inherited
}

func (h *methodHierarchy) ancestors(start methodDeclaration) (visited, roots map[methodDeclaration]bool) {
	visited, roots = make(map[methodDeclaration]bool), make(map[methodDeclaration]bool)
	pending := []methodDeclaration{start}
	for len(pending) > 0 {
		method := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if visited[method] {
			continue
		}
		visited[method] = true
		if inherited := h.inherited(method); len(inherited) > 0 {
			pending = append(pending, inherited...)
		} else {
			roots[method] = true
		}
	}
	return visited, roots
}

func (h *methodHierarchy) implementations(selected methodDeclaration) []Location {
	matched, roots := h.ancestors(selected)
	workspaceRoots := h.workspace.Roots
	if directory := filepath.Dir(h.path); len(workspaceRoots) == 0 && directory != filepath.Dir(directory) {
		workspaceRoots = []string{directory}
	}
	// An operator declaration may contain whitespace before the symbol.
	requiredName := selected.name.Name
	if strings.HasPrefix(requiredName, "operator") {
		requiredName = "operator"
	}
	for _, path := range append(h.workspace.workspaceFiles(workspaceRoots), h.path, selected.owner.path) {
		if h.matchingDocument(path, requiredName) == nil {
			continue
		}
		for _, owner := range h.declaredTypes(path) {
			method := owner.method(selected.name.Name)
			if method.name == nil || matched[method] {
				continue
			}
			_, candidateRoots := h.ancestors(method)
			for candidate := range candidateRoots {
				if roots[candidate] {
					matched[method] = true
					break
				}
			}
		}
	}
	locations := make([]Location, 0, len(matched))
	for method := range matched {
		locations = append(locations, method.location())
	}
	slices.SortFunc(locations, func(a, b Location) int {
		if byURI := cmp.Compare(a.URI, b.URI); byURI != 0 {
			return byURI
		}
		return compare(a.Range.Start, b.Range.Start)
	})
	return locations
}
