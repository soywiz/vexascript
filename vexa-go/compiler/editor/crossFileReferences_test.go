package editor

import (
	"path/filepath"
	"strings"
	"testing"
)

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
