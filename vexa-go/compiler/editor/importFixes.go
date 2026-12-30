package editor

import (
	"cmp"
	"fmt"
	"iter"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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

// ImportIndex belongs to one language server. Only the request goroutine
// publishes entries. Open buffers always take precedence over disk snapshots.
type ImportIndex struct {
	Watched                 bool
	paths                   []string
	entries                 map[string]*importSummary
	referenceSources        map[string]*referenceFile
	referenceBytes          int
	references              analysis.ReferenceIndex
	closedReferences        []closedReference
	referenceAnalysisBuilds int
}

func (index *ImportIndex) Clear() {
	index.paths = nil
	index.entries = nil
	index.referenceSources = nil
	index.referenceBytes = 0
	index.references = analysis.ReferenceIndex{}
	index.closedReferences = nil
}

// BufferChanged updates the graph without evicting the disk version behind
// an editor overlay. Closing an unsaved file can remove it from the listing.
func (index *ImportIndex) BufferChanged(uri string) {
	if path, ok := FilePath(uri); ok && filepath.Ext(path) == ".vx" {
		index.invalidateReferences(path, false, nil)
	}
}

// A close discards any draft. Compare the last resolved snapshot against
// fresh disk text on demand, even if a save notification hasn't arrived yet.
func (index *ImportIndex) BufferClosed(uri string, doc *Document) {
	if path, ok := FilePath(uri); ok && filepath.Ext(path) == ".vx" {
		index.forgetReferenceSource(path)
		index.invalidateReferences(path, true, doc)
	}
}

// InvalidateFile evicts one watched source. Project configuration and
// dependency changes still invalidate the whole resolution environment.
func (index *ImportIndex) InvalidateFile(path string, listingChanged bool) {
	if filepath.Ext(path) != ".vx" {
		index.Clear()
		return
	}
	if listingChanged {
		index.paths = nil
	}
	delete(index.entries, path)
	index.forgetReferenceSource(path)
	index.invalidateReferences(path, listingChanged, nil)
}

func (index *ImportIndex) forgetReferenceSource(path string) {
	if file := index.referenceSources[path]; file != nil {
		index.referenceBytes -= cap(file.source)
		delete(index.referenceSources, path)
	}
}

type importSymbol struct {
	Name string
	Kind int
}

type importSummary struct {
	info       os.FileInfo
	watched    bool
	symbols    []importSymbol
	extensions []analysis.Extension
}

func summarizeImports(doc *Document, info os.FileInfo) *importSummary {
	summary := &importSummary{info: info}
	if doc.Program == nil {
		return summary
	}
	summary.extensions = analysis.ExtensionDeclarations(doc.Program)
	for _, symbol := range doc.Symbols() {
		summary.symbols = append(summary.symbols, importSymbol{strings.Clone(symbol.Name), symbol.Kind})
	}
	return summary
}

func (w Workspace) importFiles(roots []string) []string {
	if w.Imports == nil || !w.Imports.Watched || len(w.Roots) == 0 {
		return workspaceSources(roots)
	}
	if w.Imports.paths == nil {
		w.Imports.paths = workspaceSources(roots)
	}
	// The importer adds aliases and removes itself from the list in place.
	return slices.Clone(w.Imports.paths)
}

// Apply the same exclusions to unsaved buffers as to files found on disk.
func workspaceImportFile(roots []string, path string) bool {
	if filepath.Ext(path) != ".vx" {
		return false
	}
	for _, root := range roots {
		rel, err := filepath.Rel(root, path)
		if err == nil && !slices.ContainsFunc(strings.Split(filepath.ToSlash(rel), "/"), func(part string) bool {
			return part == "node_modules" || strings.HasPrefix(part, ".")
		}) {
			return true
		}
	}
	return false
}

// Use the same candidate set for auto-imports, references and rename.
// An open file may not exist on disk until the first save.
func (w Workspace) workspaceFiles(roots []string) []string {
	files := w.importFiles(roots)
	for _, uri := range w.OpenURIs {
		if file, ok := FilePath(uri); ok && workspaceImportFile(roots, file) && !slices.Contains(files, file) {
			files = append(files, file)
		}
	}
	return files
}

func (w Workspace) importSources(path string) iter.Seq2[string, *importSummary] {
	return func(yield func(string, *importSummary) bool) {
		root := filepath.Dir(path)
		roots := w.Roots
		if len(roots) == 0 && root != filepath.Dir(root) {
			roots = []string{root}
		}
		files := w.workspaceFiles(roots)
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
		if index := w.Imports; index != nil {
			if index.entries == nil {
				index.entries = make(map[string]*importSummary, len(files))
			}
			maps.DeleteFunc(index.entries, func(path string, _ *importSummary) bool { return !seen[path] })
		}
		for paths := range slices.Chunk(files, 64) {
			for i, module := range w.importSummaries(paths) {
				target := paths[i]
				if module == nil {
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
		for _, symbol := range module.symbols {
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
func (w Workspace) importSummaries(paths []string) []*importSummary {
	summaries := make([]*importSummary, len(paths))
	if w.OpenDocument != nil {
		for i, path := range paths {
			if doc := w.OpenDocument(URI(path)); doc != nil {
				summaries[i] = summarizeImports(doc, nil)
			}
		}
	}
	readWorkspaceBatch(len(paths), func(i int) {
		if summaries[i] == nil {
			summaries[i] = w.diskImports(paths[i])
		}
	})
	if w.Imports != nil {
		for i, summary := range summaries {
			if summary == nil {
				delete(w.Imports.entries, paths[i])
			} else if summary.info != nil {
				w.Imports.entries[paths[i]] = summary
			}
		}
	}
	return summaries
}

func (w Workspace) diskImports(path string) *importSummary {
	var previous *importSummary
	var info os.FileInfo
	if w.Imports != nil {
		previous = w.Imports.entries[path]
		// Aliases may point outside the watched roots.
		if previous != nil && previous.watched {
			return previous
		}
		var err error
		info, err = os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		if previous != nil && previous.info.Size() == info.Size() && previous.info.ModTime().Equal(info.ModTime()) && os.SameFile(previous.info, info) {
			return previous
		}
	}
	source, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	doc := &Document{URI: URI(path), Source: string(source)}
	doc.Program, doc.ParseError = syntax.Parse(doc.Source, doc.lexerOptions())
	summary := summarizeImports(doc, info)
	summary.watched = w.Imports != nil && w.Imports.Watched && workspaceImportFile(w.Roots, path)
	return summary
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
