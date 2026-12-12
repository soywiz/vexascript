// Package vexascript provides metadata shared with the TypeScript distribution.
package vexascript

import (
	_ "embed"
	"encoding/json"
)

//go:embed package.json
var manifest []byte

var Version = readVersion()

func readVersion() string {
	var pkg struct {
		Version string
	}
	if err := json.Unmarshal(manifest, &pkg); err != nil || pkg.Version == "" {
		panic("Root package.json is missing a valid version string")
	}
	return pkg.Version
}

//go:embed cli/help.txt
var Help string

//go:embed cli/bundle-runtime.txt
var BundleRuntime string

//go:embed cli/mcp-tools.json
var MCPTools []byte

//go:embed compiler/operator-names.json
var OperatorNames []byte

//go:embed compiler/runtime/es2025.d.ts
var ECMAScriptDeclarations string
