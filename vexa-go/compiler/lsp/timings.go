package lsp

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

func formatDurationMs(ms float64) string {
	precision := 2
	if ms >= 10 {
		precision = 1
	}
	return strconv.FormatFloat(ms, 'f', precision, 64) + "ms"
}

func slowLspTimingWarning(name string, ms float64) string {
	if ms < 250 {
		return ""
	}
	label := "⚠️ SLOW"
	if ms >= 750 {
		label = "🚨 SUPER SLOW"
	}
	return label + " " + name + " took " + formatDurationMs(ms)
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
	ms := float64(time.Since(started)) / float64(time.Millisecond)
	s.logTiming(name + " self " + formatDurationMs(ms))
	if warning := slowLspTimingWarning(name+" self", ms); warning != "" {
		s.logTiming(warning)
	}
}

func (s *server) logCacheTiming(name, state string, version int) {
	if s.timingCacheEvents {
		s.logTiming(fmt.Sprintf("%s cache %s v%d", name, state, version))
	}
}

func (s *server) logTiming(message string) {
	if !s.timings {
		return
	}
	_ = s.send("window/logMessage", map[string]any{"type": 3, "message": "[Timing] " + message})
}
