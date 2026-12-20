// Package vexascript provides metadata shared with the TypeScript distribution.
package vexascript

import (
	"embed"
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

//go:embed compiler/runtime/legacy-decorator-runtime.txt
var LegacyDecoratorRuntime string

//go:embed compiler/runtime/decorator-runtime.txt
var DecoratorRuntime string

//go:embed compiler/runtime/foreign-library-runtime.txt
var ForeignLibraryRuntime string

//go:embed compiler/runtime/host-intrinsics.json
var hostIntrinsicsText []byte

var HostIntrinsics = readHostIntrinsics()

func readHostIntrinsics() map[string]string {
	var names map[string]string
	if err := json.Unmarshal(hostIntrinsicsText, &names); err != nil {
		panic("Invalid host intrinsic declarations: " + err.Error())
	}
	return names
}

//go:embed cli/mcp-tools.json
var MCPTools []byte

//go:embed compiler/lsp/keyword-completions.json
var KeywordCompletions []byte

//go:embed compiler/lsp/jsx-block-completions.json
var JSXBlockCompletions []byte

//go:embed compiler/lsp/standard-symbols.json
var StandardCompletionSymbols []byte

//go:embed compiler/runtime/vexascript.d.vx
var RuntimeDeclarations string

//go:embed cli/test-declarations.txt
var TestDeclarations string

//go:embed compiler/node-builtins.json
var NodeBuiltins []byte

//go:embed compiler/operator-names.json
var OperatorNames []byte

//go:embed compiler/runtime/es2025.d.ts
var ECMAScriptDeclarations string

//go:embed compiler/runtime/dom.d.ts
var DOMDeclarations string

//go:embed cli/help-all.txt
var FullHelp string

//go:embed cli/command-help/*.txt
var commandHelp embed.FS

func CommandHelp(name string) ([]byte, bool) {
	content, err := commandHelp.ReadFile("cli/command-help/" + name + ".txt")
	return content, err == nil
}
