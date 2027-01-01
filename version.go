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

//go:embed vexa-ts/cli/help.txt
var Help string

//go:embed vexa-ts/cli/bundle-runtime.txt
var BundleRuntime string

//go:embed vexa-ts/compiler/runtime/legacy-decorator-runtime.txt
var LegacyDecoratorRuntime string

//go:embed vexa-ts/compiler/runtime/decorator-runtime.txt
var DecoratorRuntime string

//go:embed vexa-ts/compiler/runtime/foreign-library-runtime.txt
var ForeignLibraryRuntime string

//go:embed vexa-ts/compiler/runtime/host-intrinsics.json
var hostIntrinsicsText []byte

var HostIntrinsics = readHostIntrinsics()

func readHostIntrinsics() map[string]string {
	var names map[string]string
	if err := json.Unmarshal(hostIntrinsicsText, &names); err != nil {
		panic("Invalid host intrinsic declarations: " + err.Error())
	}
	return names
}

//go:embed vexa-ts/cli/mcp/mcp-tools.json
var MCPTools []byte

//go:embed vexa-ts/compiler/editor/keyword-completions.json
var KeywordCompletions []byte

//go:embed vexa-ts/compiler/editor/jsx-block-completions.json
var JSXBlockCompletions []byte

//go:embed vexa-ts/compiler/editor/standard-symbols.json
var StandardCompletionSymbols []byte

//go:embed vexa-ts/compiler/runtime/vexascript.d.vx
var RuntimeDeclarations string

//go:embed vexa-ts/compiler/runtime/test-declarations.txt
var TestDeclarations string

//go:embed vexa-ts/cli/test-flags.txt
var TestFlagsWithValues string

//go:embed vexa-ts/compiler/modulegraph/node-builtins.json
var NodeBuiltins []byte

//go:embed vexa-ts/compiler/operator-names.json
var OperatorNames []byte

//go:embed vexa-ts/compiler/lexer/tokens.json
var LexerTokens []byte

//go:embed vexa-ts/compiler/runtime/es2025.d.ts
var ECMAScriptDeclarations string

//go:embed vexa-ts/compiler/runtime/dom.d.ts
var DOMDeclarations string

//go:embed vexa-ts/cli/help-all.txt
var FullHelp string

//go:embed shared/starter/*.txt
var Starter embed.FS

//go:embed shared/command-help/*.txt
var commandHelp embed.FS

//go:embed shared/syntax-assets/*.txt
var syntaxAssets embed.FS

func SyntaxAsset(target string) ([]byte, error) {
	return syntaxAssets.ReadFile("shared/syntax-assets/" + target + ".txt")
}

func CommandHelp(name string) ([]byte, bool) {
	content, err := commandHelp.ReadFile("shared/command-help/" + name + ".txt")
	return content, err == nil
}
