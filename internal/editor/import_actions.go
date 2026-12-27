package editor

import (
	"cmp"
	"fmt"
	"iter"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

var importableDiagnostics = []*regexp.Regexp{
	regexp.MustCompile(`^Undefined variable '([A-Za-z_][A-Za-z0-9_]*)'$`),
	regexp.MustCompile(`^Property '([A-Za-z_][A-Za-z0-9_]*)' does not exist on type '.+'$`),
	regexp.MustCompile(`^Unknown type '\s*([A-Za-z_][A-Za-z0-9_]*).*?'\. Expected builtin type \(int, number, string, boolean, bigint, long, void\) or declared class/interface(?:/type parameter)?$`),
}

type importCandidate struct {
	name      string
	path      string
	kind      int
	typeOnly  bool
	preferred bool
}

func (w Workspace) AutoImportActions(doc *Document, diagnostics []ActionDiagnostic) []CodeAction {
	if doc == nil || doc.Program == nil || len(diagnostics) == 0 {
		return nil
	}
	path, ok := FilePath(doc.URI)
	if !ok {
		return nil
	}
	imported, paths := doc.importedNamesAndPaths()
	var names []string
	requested := make(map[string]bool)
	for _, diagnostic := range diagnostics {
		if diagnostic.Source != "vexa-sema" {
			continue
		}
		for _, pattern := range importableDiagnostics {
			if captures := pattern.FindStringSubmatch(diagnostic.Message); len(captures) > 1 {
				name := captures[1]
				if !requested[name] && !imported[name] {
					requested[name] = true
					names = append(names, name)
				}
				break
			}
		}
	}
	if len(names) == 0 {
		return nil
	}
	candidates := w.importCandidates(path, paths, func(name string) bool { return requested[name] })
	var actions []CodeAction
	for _, name := range names {
		for _, candidate := range candidates[name] {
			title := fmt.Sprintf("Import '%s' from '%s'", candidate.name, candidate.path)
			actions = append(actions, doc.quickFix(title, doc.importEdit(candidate)))
		}
	}
	return actions
}

func (d *Document) importedNamesAndPaths() (map[string]bool, map[string]bool) {
	imported := make(map[string]bool)
	paths := make(map[string]bool)
	for _, statement := range d.Program.Body {
		if declaration, ok := statement.(*syntax.Import); ok {
			paths[declaration.Path()] = true
			for _, binding := range declaration.Specifiers {
				imported[binding.Imported.Name] = true
			}
		}
	}
	return imported, paths
}

func (w Workspace) importSources(path string) iter.Seq2[string, *Document] {
	return func(yield func(string, *Document) bool) {
		root := filepath.Dir(path)
		roots := w.Roots
		if len(roots) == 0 && root != filepath.Dir(root) {
			roots = []string{root}
		}
		files := workspaceSources(roots)
		aliases := make(map[string]string)
		for alias := range project.ResolveImportPaths(root).Mappings {
			if target, err := modulegraph.Resolve(path, alias); err == nil && target != "" {
				files = append(files, target)
				if previous := aliases[target]; previous == "" || previous < alias {
					aliases[target] = alias
				}
			}
		}
		seen := map[string]bool{path: true}
		files = slices.DeleteFunc(files, func(target string) bool {
			if seen[target] {
				return true
			}
			seen[target] = true
			return false
		})
		for paths := range slices.Chunk(files, 64) {
			for i, module := range w.importDocuments(paths) {
				target := paths[i]
				if module == nil || module.Program == nil {
					continue
				}
				importPath := aliases[target]
				if importPath == "" {
					relative, err := filepath.Rel(root, target)
					if err != nil {
						continue
					}
					importPath = filepath.ToSlash(relative)
					if !strings.HasPrefix(importPath, ".") {
						importPath = "./" + importPath
					}
				}
				if !yield(importPath, module) {
					return
				}
			}
		}
	}
}

func (w Workspace) importCandidates(path string, imported map[string]bool, matches func(string) bool) map[string][]importCandidate {
	candidates := make(map[string][]importCandidate)
	for importPath, module := range w.importSources(path) {
		for _, symbol := range module.Symbols() {
			if matches(symbol.Name) && !slices.ContainsFunc(candidates[symbol.Name], func(candidate importCandidate) bool {
				return candidate.path == importPath
			}) {
				candidates[symbol.Name] = append(candidates[symbol.Name], importCandidate{
					name: symbol.Name, path: importPath, kind: symbol.Kind, typeOnly: symbol.Kind == 11, preferred: imported[importPath],
				})
			}
		}
	}
	for specifier, exported := range modulegraph.DependencyExports(path, imported, matches) {
		candidate := importCandidate{name: exported.Name, path: specifier, typeOnly: exported.TypeOnly, preferred: imported[specifier]}
		switch exported.Declaration.(type) {
		case *syntax.Class:
			candidate.kind = 5
		case *syntax.Interface, *syntax.TypeAlias:
			candidate.kind, candidate.typeOnly = 11, true
		case *syntax.Function:
			candidate.kind = 12
		case *syntax.Variable:
			candidate.kind = 13
		default:
			continue
		}
		if !slices.ContainsFunc(candidates[exported.Name], func(existing importCandidate) bool {
			return existing.path == specifier
		}) {
			candidates[exported.Name] = append(candidates[exported.Name], candidate)
		}
	}

	for _, matches := range candidates {
		slices.SortFunc(matches, func(a, b importCandidate) int {
			if a.preferred != b.preferred {
				if a.preferred {
					return -1
				}
				return 1
			}
			return cmp.Compare(a.path, b.path)
		})
	}
	return candidates
}

// Keep access to the editor's open documents on the request goroutine.
// Only disk reads and parsing run independently. Return in source order so
// duplicate names still select the same extension and import edit.
func (w Workspace) importDocuments(paths []string) []*Document {
	docs := make([]*Document, len(paths))
	if w.OpenDocument != nil {
		for i, path := range paths {
			docs[i] = w.OpenDocument(URI(path))
		}
	}
	workers := min(4, runtime.GOMAXPROCS(0), len(paths))
	load := func(start int) {
		for i := start; i < len(paths); i += workers {
			if docs[i] == nil {
				docs[i] = parseImportFile(paths[i])
			}
		}
	}
	var wg sync.WaitGroup
	for i := 1; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			load(i)
		}()
	}
	load(0)
	wg.Wait()
	return docs
}

func parseImportFile(path string) *Document {
	uri := URI(path)
	source, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	doc := &Document{URI: uri, Source: string(source)}
	doc.Program, doc.ParseError = syntax.Parse(doc.Source, doc.lexerOptions())
	return doc
}

func (d *Document) importEdit(candidate importCandidate) Edit {
	var existing *syntax.Import
	lastLine := 0
	for _, statement := range d.Program.Body {
		declaration, ok := statement.(*syntax.Import)
		if !ok {
			break
		}
		lastLine = declaration.Range.End.Line + 1
		if declaration.Path() == candidate.path && (existing == nil || existing.NamespaceImport != nil) {
			existing = declaration
		}
	}
	if existing != nil {
		if existing.NamespaceImport == nil {
			return mergeNamedImport(existing, candidate)
		}
		lastLine = existing.Range.End.Line + 1
	}
	keyword := "import"
	if candidate.typeOnly {
		keyword += " type"
	}
	point := Position{Line: lastLine}
	return Edit{Range{point, point}, fmt.Sprintf("%s { %s } from %q\n", keyword, candidate.name, candidate.path)}
}

func mergeNamedImport(existing *syntax.Import, candidate importCandidate) Edit {
	var clauses []string
	if existing.DefaultImport != nil {
		clauses = append(clauses, existing.DefaultImport.Name)
	}
	var names []string
	for _, specifier := range existing.Specifiers {
		name := specifier.Imported.Name
		if specifier.TypeOnly {
			name = "type " + name
		}
		names = append(names, name)
	}
	name := candidate.name
	if candidate.typeOnly {
		name = "type " + name
	}
	names = append(names, name)
	clauses = append(clauses, "{ "+strings.Join(names, ", ")+" }")
	keyword := "import"
	if existing.TypeOnly {
		keyword += " type"
	}
	return Edit{LSPRange(existing), fmt.Sprintf("%s %s from %q", keyword, strings.Join(clauses, ", "), candidate.path)}
}
