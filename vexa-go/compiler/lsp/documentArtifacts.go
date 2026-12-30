package lsp

import "github.com/soywiz/vexascript/vexa-go/compiler/editor"

type tokenRequest struct {
	selection editor.Range
	ranged    bool
}

type documentArtifacts struct {
	diagnostics      *documentDiagnosticReport
	tokens           map[tokenRequest]editor.SemanticTokens
	analysisResolved bool
}

func (s *server) documentArtifacts(uri string) *documentArtifacts {
	if s.artifacts == nil {
		s.artifacts = make(map[string]*documentArtifacts)
	}
	if cached := s.artifacts[uri]; cached != nil {
		return cached
	}
	cached := &documentArtifacts{}
	s.artifacts[uri] = cached
	return cached
}
