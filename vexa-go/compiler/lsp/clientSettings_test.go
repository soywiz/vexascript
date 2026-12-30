package lsp

import (
	"bytes"
	"testing"
)

func TestIgnoreOlderConfigurationReply(t *testing.T) {
	var out bytes.Buffer
	s := server{out: &out}
	for range 2 {
		if err := s.requestConfiguration(); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.handleClientResponse([]byte(`{"id":2,"result":[{"referenceCodeLens":{"enabled":true},"lsp":{"timings":{"enabled":true}}}]}`)); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := s.handleClientResponse([]byte(`{"id":1,"result":[{"inlayHints":{"types":false}}]}`)); err != nil {
		t.Fatal(err)
	}
	if !s.referenceCodeLens || !s.timings || !s.inlayTypes || out.Len() != 0 {
		t.Fatalf("stale configuration changed settings or triggered a refresh: %s", out.String())
	}
}
