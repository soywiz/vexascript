package analysis

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

// ReferenceIndex holds conservative candidates. The editor still checks the
// declaration identity of every use, including quoted keys and overloads.
type ReferenceIndex struct {
	files       map[string]referenceFile
	importers   map[string]map[string]bool
	dirty       map[string]bool
	order       map[string]int
	listChanged bool
	Builds      int
}

type referenceFile struct {
	names   map[string]bool
	imports map[string]bool
}

// Keep consumers of untracked re-exports eligible without retaining the
// sources outside the watched roots. Empty paths cannot name a source file.
const outsideWorkspace = ""

func referenceNames(source string) map[string]bool {
	if strings.Contains(source, "\\") {
		return nil // Escapes may spell a name indirectly.
	}
	names := make(map[string]bool)
	for i := 0; i < len(source); {
		if source[i] >= 128 || !lexer.IsIdentifierPart(int(source[i])) || source[i] >= '0' && source[i] <= '9' {
			i++
			continue
		}
		start := i
		for i < len(source) && source[i] < 128 && lexer.IsIdentifierPart(int(source[i])) {
			i++
		}
		if word := source[start:i]; !names[word] {
			names[strings.Clone(word)] = true
		}
	}
	return names
}

func (index *ReferenceIndex) Invalidate(path string, checkListing bool) {
	if index.order == nil {
		return
	}
	index.dirty[path] = true
	if _, known := index.order[path]; checkListing || !known {
		index.listChanged = true
	}
}

func (index *ReferenceIndex) remove(path string) {
	for target := range index.files[path].imports {
		users := index.importers[target]
		delete(users, path)
		if len(users) == 0 {
			delete(index.importers, target)
		}
	}
	delete(index.files, path)
}

// Pending returns only changed sources. Call Replace for each readable one
// before querying Candidates. A missing file stays removed from the graph.
func (index *ReferenceIndex) Pending(list func() []string) []string {
	if index.order == nil {
		index.files = make(map[string]referenceFile)
		index.importers = make(map[string]map[string]bool)
		index.dirty = make(map[string]bool)
		index.listChanged = true
	}
	if index.listChanged {
		index.listChanged = false
		order := make(map[string]int)
		for i, path := range list() {
			if _, ok := order[path]; ok {
				continue
			}
			order[path] = i
			if _, ok := index.order[path]; !ok {
				index.dirty[path] = true
			}
		}
		for path := range index.order {
			if _, ok := order[path]; !ok {
				index.remove(path)
			}
		}
		index.order = order
	}
	work := make([]string, 0, len(index.dirty))
	for path := range index.dirty {
		if _, ok := index.order[path]; !ok {
			continue
		}
		index.remove(path)
		work = append(work, path)
	}
	clear(index.dirty)
	index.Builds += len(work)
	return work
}

// Replace publishes one file from the pending batch. An import records each
// consulted .vx path and whether the resolver selected it.
func (index *ReferenceIndex) Replace(path, source string, imports map[string]bool) {
	for target, resolved := range imports {
		if _, listed := index.order[target]; resolved && !listed {
			imports[outsideWorkspace] = true
			break
		}
	}
	index.files[path] = referenceFile{names: referenceNames(source), imports: imports}
	for target := range imports {
		if index.importers[target] == nil {
			index.importers[target] = make(map[string]bool)
		}
		index.importers[target][path] = true
	}
}

// Reachable includes the changed file and all its transitive importers.
func (index *ReferenceIndex) Reachable(target string) map[string]bool {
	paths := []string{target}
	seen := map[string]bool{target: true}
	for i := 0; i < len(paths); i++ {
		for importer := range index.importers[paths[i]] {
			if !seen[importer] {
				seen[importer] = true
				paths = append(paths, importer)
			}
		}
	}
	return seen
}

// CanReuseAnalysis excludes untracked inputs and their consumers.
func (index *ReferenceIndex) CanReuseAnalysis(path string) bool {
	_, indexed := index.files[path]
	return indexed && len(index.dirty) == 0 && (len(index.importers[outsideWorkspace]) == 0 || !index.Reachable(outsideWorkspace)[path])
}

// Candidates traverses importers before filtering names so a re-export that
// never spells the field can still lead to a consumer of that field.
func (index *ReferenceIndex) Candidates(target, name string) []string {
	var paths []string
	if filepath.Ext(target) == ".vx" {
		seen := index.Reachable(target)
		if len(index.importers[outsideWorkspace]) > 0 {
			for path := range index.Reachable(outsideWorkspace) {
				seen[path] = true
			}
		}
		for path := range seen {
			paths = append(paths, path)
		}
	} else {
		for path := range index.order {
			paths = append(paths, path)
		}
	}
	identifier := name != "" && (name[0] < '0' || name[0] > '9') && strings.IndexFunc(name, func(c rune) bool { return c >= 128 || !lexer.IsIdentifierPart(int(c)) }) < 0
	paths = slices.DeleteFunc(paths, func(path string) bool {
		names := index.files[path].names
		_, listed := index.order[path]
		return !listed || path != target && identifier && names != nil && !names[name]
	})
	slices.SortFunc(paths, func(a, b string) int { return cmp.Compare(index.order[a], index.order[b]) })
	return paths
}
