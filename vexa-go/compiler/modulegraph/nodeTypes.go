package modulegraph

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

// nodeFunctionTypes reads promise signatures from the installed Node declarations.
// The payload type remains unknown until overload selection is supported.
func nodeFunctionTypes(importer, specifier string) map[string]analysis.ImportedType {
	name := strings.TrimPrefix(specifier, "node:")
	if !IsNodeBuiltin(specifier) || !fs.ValidPath(name) || name == "." {
		return nil
	}
	var source []byte
	for directory := filepath.Dir(importer); ; directory = filepath.Dir(directory) {
		path := filepath.Join(directory, "node_modules", "@types", "node", filepath.FromSlash(name)+".d.ts")
		content, err := os.ReadFile(path)
		if err == nil {
			source = content
			break
		}
		if filepath.Dir(directory) == directory {
			return nil
		}
	}
	tokens, err := lexer.Tokenize(string(source), lexer.Options{TypeScript: true})
	if err != nil {
		return nil
	}

	functions := make(map[string]analysis.ImportedType)
	for i, token := range tokens {
		if token.Kind != lexer.Identifier || token.Value.String() != "function" || i+2 >= len(tokens) ||
			tokens[i+1].Kind != lexer.Identifier {
			continue
		}
		if promiseReturnType(tokens[i+2:]) {
			functions[tokens[i+1].Value.String()] = analysis.ImportedType{Function: true, Type: "Promise<any>"}
		}
	}
	return functions
}

func promiseReturnType(tokens []lexer.Token) bool {
	depth := 0
	for i, token := range tokens {
		if token.Kind != lexer.Symbol {
			if token.Kind == lexer.EndOfFile {
				return false
			}
			continue
		}
		switch token.Value.String() {
		case "(":
			depth++
		case ")":
			depth--
			if depth == 0 {
				return i+2 < len(tokens) && tokens[i+1].Kind == lexer.Symbol && tokens[i+1].Value.String() == ":" &&
					tokens[i+2].Kind == lexer.Identifier && tokens[i+2].Value.String() == "Promise"
			}
		case ";", "}":
			if depth == 0 {
				return false
			}
		}
	}
	return false
}
