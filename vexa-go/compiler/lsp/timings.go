package lsp

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
)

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

func (s *server) documentReport(uri string, open openDocument) documentDiagnosticReport {
	if open.Document == nil {
		return documentDiagnosticReport{Kind: "full", Items: []diagnostic{}}
	}
	cached := s.documentArtifacts(uri)
	if cached.diagnostics != nil {
		s.logCacheTiming("textDocument/diagnostic", "hit", open.version)
		return *cached.diagnostics
	}
	s.logCacheTiming("textDocument/diagnostic", "miss", open.version)
	started := time.Now()
	report := documentDiagnosticReport{
		Kind: "full", Items: s.documentDiagnostics(open.Document), ResultID: strconv.Itoa(open.version),
	}
	s.logElapsedTiming("textDocument/diagnostic::localDiagnostics", started)
	s.logElapsedTiming("textDocument/diagnostic", started)
	cached.diagnostics = &report
	return report
}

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

func (s *server) logOperationTiming(name string, started time.Time) {
	if name == "textDocument/diagnostic" || strings.HasPrefix(name, "textDocument/semanticTokens/") {
		return
	}
	if name == "initialize" || strings.HasPrefix(name, "textDocument/") || strings.HasPrefix(name, "workspace/") {
		s.logElapsedTiming(name, started)
	}
}

func (s *server) logElapsedTiming(name string, started time.Time) {
	if !s.timings {
		return
	}
	duration := time.Since(started)
	ms := float64(duration) / float64(time.Millisecond)
	precision := 2
	if ms >= 10 {
		precision = 1
	}
	formatted := strconv.FormatFloat(ms, 'f', precision, 64) + "ms"
	s.logTiming(name + " self " + formatted)
	if duration >= 250*time.Millisecond {
		severity := "⚠️ SLOW"
		if duration >= 750*time.Millisecond {
			severity = "🚨 SUPER SLOW"
		}
		s.logTiming(severity + " " + name + " self took " + formatted)
	}
}

func (s *server) logCacheTiming(name, state string, version int) {
	if s.timingCacheEvents {
		s.logTiming(fmt.Sprintf("%s cache %s v%d", name, state, version))
	}
}

func (s *server) logTiming(message string) {
	_ = s.send("window/logMessage", map[string]any{"type": 3, "message": "[Timing] " + message})
}
