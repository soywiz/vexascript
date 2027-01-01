package modulegraph

import (
	"encoding/json"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/runtime/jsmodule"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Module struct {
	Source          string
	Path            string
	ID              string
	Static          bool
	JSXImportSource string
	Program         *syntax.Program
	JavaScript      *jsmodule.Module
	Analysis        *analysis.Result
	Dependencies    []Dependency
	Assets          map[*syntax.Import]Asset
	GlobalSpecifier string
}

type Asset struct {
	Path string
	JSON json.RawMessage
	Text *string
}

type Dependency struct {
	Specifier    string
	Module       *Module
	NodeExternal bool
}

// EmitsRawTypeScript reports whether the bundle emits this module from syntax.
func (m *Module) EmitsRawTypeScript() bool {
	extension := strings.ToLower(filepath.Ext(m.Path))
	return !m.Static && (extension == ".ts" || extension == ".tsx")
}

type Graph struct {
	Entry *Module
	// Dependencies precede their importers. IDs are assigned on discovery.
	Modules                []*Module
	GlobalModules          []*Module
	AssumeGlobals          bool
	experimentalDecorators bool
	analysisSources        <-chan *declarationSources
}

type ReadModule func(string) (*syntax.Program, error)

type Options struct {
	NodeExternals bool
	// Prefetch can prepare a source module before ReadModule consumes it.
	Prefetch func(string)
}
