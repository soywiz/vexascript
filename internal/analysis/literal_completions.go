package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (r *Result) LiteralTypes(expression syntax.Node) []string {
	member := r.typeMembers[expression]
	if member.name == "" {
		member.name = r.Types[expression]
	}

	var names []string
	for _, alternative := range member.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		if _, ok := literalPrimitive(name); ok {
			names = append(names, name)
		}
	}
	return names
}

// ObjectValueLiteralTypes returns the finite values from a contextual field type.
func (r *Result) ObjectValueLiteralTypes(entry *syntax.ObjectEntry) []string {
	member := r.objectValueTypes[entry]
	if member.scope == nil {
		return nil
	}
	resolved := member.resolvedName(make(map[aliasReference]bool))
	var names []string
	for _, candidate := range splitTypeList(resolved, '|') {
		if _, literal := literalPrimitive(candidate); literal && !slices.Contains(names, candidate) {
			names = append(names, candidate)
		}
	}
	return names
}
