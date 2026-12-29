package modulegraph

import (
	"encoding/json"

	"github.com/soywiz/vexascript"
)

var nodeBuiltins = func() map[string]bool {
	var declarations struct {
		Bare       []string
		PrefixOnly []string
	}
	if err := json.Unmarshal(vexascript.NodeBuiltins, &declarations); err != nil {
		panic("Invalid built-in Node module declarations: " + err.Error())
	}
	modules := make(map[string]bool, 2*len(declarations.Bare)+len(declarations.PrefixOnly))
	for _, name := range declarations.Bare {
		modules[name] = true
		modules["node:"+name] = true
	}
	for _, name := range declarations.PrefixOnly {
		modules[name] = true
	}
	return modules
}()

// IsNodeBuiltin reports whether the runtime recognizes a Node built-in module name.
func IsNodeBuiltin(specifier string) bool {
	return nodeBuiltins[specifier]
}
