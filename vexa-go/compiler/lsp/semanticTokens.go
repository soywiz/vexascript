package lsp

import (
	"time"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
)

func (s *server) semanticTokens(uri string, open openDocument, selection *editor.Range) editor.SemanticTokens {
	if open.Document == nil {
		return open.SemanticTokens(selection, false)
	}
	name := "textDocument/semanticTokens/full"
	key := tokenRequest{}
	if selection != nil {
		name = "textDocument/semanticTokens/range"
		key = tokenRequest{selection: *selection, ranged: true}
	}
	cached := s.documentArtifacts(uri)
	if !cached.analysisResolved {
		s.logTiming(name + " work localSyntaxFastPaths=1 analysisSessionRequests=0")
		return open.SemanticTokens(selection, false)
	}
	if tokens, found := cached.tokens[key]; found {
		s.logCacheTiming(name, "hit", open.version)
		return tokens
	}
	if full, found := cached.tokens[tokenRequest{}]; selection != nil && found {
		s.logCacheTiming(name, "hit", open.version)
		tokens := editor.SliceSemanticTokens(full, *selection)
		cached.tokens[key] = tokens
		return tokens
	}
	s.logCacheTiming(name, "miss", open.version)
	if cached.tokens == nil {
		cached.tokens = make(map[tokenRequest]editor.SemanticTokens)
	}
	started := time.Now()
	tokens := open.SemanticTokens(selection, true)
	s.logElapsedTiming(name+"::buildTokens", started)
	s.logElapsedTiming(name, started)
	cached.tokens[key] = tokens
	return tokens
}
