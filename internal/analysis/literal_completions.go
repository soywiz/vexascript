package analysis

import "github.com/soywiz/vexascript/internal/syntax"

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
