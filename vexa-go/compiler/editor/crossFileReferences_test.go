package editor

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestClosedReferenceAnalysis(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "point.vx")
	point := Open(URI(path), "class Point(val x: number)")
	client := filepath.Join(root, "client.vx")
	source := "import { Point } from /* module */ \"./po\\u0069nt\"\nval n = Point(1).x"
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(path, point.Source)
	write(client, source)
	open := map[string]*Document{point.URI: point}
	index := &ImportIndex{Watched: true}
	w := Workspace{Roots: []string{root}, Imports: index, OpenURIs: []string{point.URI},
		OpenDocument: func(uri string) *Document { return open[uri] }}
	check := func(count, builds int) {
		t.Helper()
		refs := w.References(point, Position{0, strings.Index(point.Source, "x:")}, true)
		if len(refs) != count || index.referenceAnalysisBuilds != builds {
			t.Fatalf("got %v in %d analyses, want %d in %d", refs, index.referenceAnalysisBuilds, count, builds)
		}
	}
	check(2, 1)
	index.InvalidateFile(filepath.Join(root, "unrelated.vx"), true)
	check(2, 1)
	index.InvalidateFile(path, false)
	check(2, 2)
	open[URI(client)] = ParseDocument(URI(client), "val x = 1")
	w.OpenURIs = append(w.OpenURIs, URI(client))
	index.BufferChanged(URI(client))
	check(1, 2)
	delete(open, URI(client))
	w.OpenURIs = w.OpenURIs[:1]
	index.BufferClosed(URI(client), nil)
	check(2, 3)
	closeAnalyzed := func() {
		doc := Open(URI(client), source)
		open[doc.URI] = doc
		index.BufferChanged(doc.URI)
		check(2, 3)
		delete(open, doc.URI)
		index.BufferClosed(doc.URI, doc)
	}
	closeAnalyzed()
	check(2, 3)
	write(client, strings.ReplaceAll(source, "Point(1).x", "0 // x"))
	closeAnalyzed()
	check(1, 4)
	write(client, source)
	index.InvalidateFile(client, false)
	check(2, 5)
}

func TestIncrementalReferenceIndex(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "point.vx")
	point := Open(URI(path), "class Point(val x: number)")
	bridge := filepath.Join(root, "bridge.vx")
	client := filepath.Join(root, "client.vx")
	const forward = "export * from './point'\nexport * from './client'"
	write := func(name, source string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(path, point.Source)
	write(client, "import { Point } from './bridge'\nval n = Point(1)['x']")
	write(filepath.Join(root, "other.vx"), "import { Point } from './point'\nexport val extra = Point(1)")
	open := map[string]*Document{point.URI: point}
	index := &ImportIndex{Watched: true}
	w := Workspace{Roots: []string{root}, Imports: index, OpenURIs: []string{point.URI},
		OpenDocument: func(uri string) *Document { return open[uri] }}
	check := func(builds int, want ...string) {
		t.Helper()
		var got []string
		for file := range w.referencePrograms(point, path, "x") {
			got = append(got, file)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) || index.references.Builds != builds {
			t.Fatalf("got %v in %d builds, want %v in %d", got, index.references.Builds, want, builds)
		}
	}
	check(3, path)
	w.OpenURIs = append(w.OpenURIs, URI(bridge))
	open[URI(bridge)] = ParseDocument(URI(bridge), forward)
	index.BufferChanged(URI(bridge))
	check(4, client, path)
	check(4, client, path)
	open[URI(bridge)] = ParseDocument(URI(bridge), "export * from './client'")
	index.BufferChanged(URI(bridge))
	check(5, path)
	open[URI(bridge)] = ParseDocument(URI(bridge), forward)
	index.BufferChanged(URI(bridge))
	check(6, client, path)
	delete(open, URI(bridge))
	w.OpenURIs = w.OpenURIs[:1]
	index.BufferClosed(URI(bridge), nil)
	check(6, path)
	write(bridge, forward)
	index.InvalidateFile(bridge, true)
	check(7, client, path)
	index.rememberReference(client, Open(URI(client), "val test = 1"))
	if len(index.closedReferences) != 1 {
		t.Fatal("expected a cached consumer")
	}
	index.InvalidateFile(path, false)
	if len(index.closedReferences) != 0 {
		t.Fatal("retained a consumer through a stale re-export")
	}
	write(client, "import { Point } from './bridge'\nval extra = Point(1)")
	index.InvalidateFile(client, false)
	check(9, path)
	// A re-export can cross the boundary of the indexed workspace.
	external := filepath.Join(t.TempDir(), "lib.vx")
	write(external, "export * from '"+path+"'")
	write(client, "import { Point } from '"+external+"'\nval n = Point(1).x")
	index.InvalidateFile(client, false)
	check(10, client, path)
}

func TestReferenceProgramsFollowWatchedAndUnsavedReexports(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "point.vx")
	point := Open(URI(path), "class Point(val x: number)")
	bridge := filepath.Join(root, "bridge.vx")
	client := filepath.Join(root, "client.vx")
	write := func(name, source string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(path, point.Source)
	write(client, "import { Point } from './bridge'\nval n = Point(1).x")
	write(bridge, "export * from './point'")
	var draft *Document
	w := Workspace{Roots: []string{root}, Imports: &ImportIndex{Watched: true}, OpenDocument: func(uri string) *Document {
		if uri == URI(bridge) {
			return draft
		}
		return nil
	}}
	check := func(want bool) {
		t.Helper()
		found := false
		for file := range w.referencePrograms(point, path, "x") {
			found = found || file == client
		}
		if found != want {
			t.Fatalf("client reachable = %v, want %v", found, want)
		}
	}
	check(true)
	draft = ParseDocument(URI(bridge), "export * from './client'")
	check(false)
	draft = nil
	check(true)
	write(bridge, "export class Point(val x: number)")
	w.Imports.Clear()
	check(false)
}

func TestMemberReferencesOnlyResolveMatchingObjectKeys(t *testing.T) {
	before, after, _ := strings.Cut(`interface Model { balance: number; other: number }
const a: Model = { "balance": 1, other: 2 }
const b: Model = { ["balance"]: 3, other: 4 }
console.log(a.^^^balance, b["balance"])`, "^^^")
	d := Open(URI(filepath.Join(t.TempDir(), "main.vx")), before+after)
	pos := Position{strings.Count(before, "\n"), len(before) - strings.LastIndexByte(before, '\n') - 1}
	if got := d.References(pos, true); len(got) != 5 {
		t.Fatalf("expected the declaration, two keys and both uses, got %v", got)
	}
	if got := d.contextualFieldLookups.Load(); got != 2 {
		t.Fatalf("expected two matching object keys, resolved %d", got)
	}
}

func TestMemberReferencesSkipUnrelatedPrograms(t *testing.T) {
	root := t.TempDir()
	point := Open(URI(filepath.Join(root, "point.vx")), "class Point(val x: number)")
	other := Open(URI(filepath.Join(root, "other.vx")), "interface Other { x: number }\nval unrelated: Other = { x: 1 }")
	w := Workspace{
		Roots: []string{root}, OpenURIs: []string{point.URI, other.URI},
		OpenDocument: func(uri string) *Document {
			if uri == other.URI {
				return other
			}
			return nil
		},
	}
	if refs := w.References(point, Position{0, strings.Index(point.Source, "x:")}, true); len(refs) != 1 {
		t.Fatal(refs)
	}
	if other.contextualFieldLookups.Load() != 0 {
		t.Fatal("looked up object keys in an unrelated module")
	}
}

func TestFieldReferencesResolveOnlyTheSelectedKey(t *testing.T) {
	const source = `import { draw } from "./draw"
interface Row { balance: number; other: number }
const a: Row = { "balance": 1, other: 2 }
const b: Row = { ["balance"]: 3, other: 4 }
console.log(a.balance, b["balance"])
const c: { nested: { balance: number } } = { nested: { balance: 5 } }
console.log(c.nested.balance)`
	d := Open(URI(filepath.Join(t.TempDir(), "main.vx")), source)
	for _, test := range []struct {
		cursor  string
		count   int
		lookups int64
	}{
		{"^^^import", 0, 0},
		{"Row ^^^=", 0, 0},
		{"Row { ^^^balance", 5, 3},
		{`"^^^balance": 1`, 5, 3},
		{`["^^^balance"]: 3`, 5, 3},
		{"nested: { ^^^balance: number", 3, 3},
		{"a.^^^balance", 5, 3},
	} {
		prefix, suffix, _ := strings.Cut(test.cursor, "^^^")
		offset := strings.Index(source, prefix+suffix)
		if offset < 0 {
			t.Fatal(test.cursor)
		}
		before := source[:offset+len(prefix)]
		position := Position{strings.Count(before, "\n"), len(before) - strings.LastIndexByte(before, '\n') - 1}
		start := d.contextualFieldLookups.Load()
		if refs := d.References(position, true); len(refs) != test.count {
			t.Errorf("%s returned %v, want %d references", test.cursor, refs, test.count)
		}
		if delta := int64(d.contextualFieldLookups.Load() - start); delta != test.lookups {
			t.Errorf("%s resolved %d object keys, want %d", test.cursor, delta, test.lookups)
		}
	}
}
