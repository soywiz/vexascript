package editor

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestRepeatedCalls(t *testing.T) {
	source, err := os.ReadFile(filepath.Join(test.ParityDir("document-features"), "repeated-calls.input"))
	if err != nil {
		t.Fatal(err)
	}
	doc := Open("file:///test.vx", string(source))
	target := doc.PrepareCallHierarchy(Position{0, 5})[0]
	incoming := doc.IncomingCalls(target)
	if len(incoming) != 2 || incoming[0].From.Name != "first" || len(incoming[0].FromRanges) != 2 ||
		incoming[1].From.Name != "second" || len(incoming[1].FromRanges) != 1 {
		t.Fatalf("unexpected incoming calls: %+v", incoming)
	}
	outgoing := doc.OutgoingCalls(*incoming[0].From)
	if len(outgoing) != 2 {
		t.Fatalf("unexpected outgoing calls: %+v", outgoing)
	}
	for i, call := range outgoing {
		if *call.To != target || len(call.FromRanges) != 1 || call.FromRanges[0] != incoming[0].FromRanges[i] {
			t.Fatalf("unexpected call site: %+v", call)
		}
	}
}
