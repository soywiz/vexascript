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
