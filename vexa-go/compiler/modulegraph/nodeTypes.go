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

func resolveNodeModulesTypingsPath(importer, specifier string) string {
	if path := findPackageEntry(importer, specifier, resolvePackageDeclaration); path != "" || strings.HasPrefix(specifier, "@types/") {
		return path
	}
	return findPackageEntry(importer, typesPackageNameFor(specifier), resolvePackageDeclaration)
}

func typesPackageNameFor(name string) string {
	// DefinitelyTyped publishes @scope/name as @types/scope__name.
	if scoped, ok := strings.CutPrefix(name, "@"); ok {
		name = strings.Replace(scoped, "/", "__", 1)
	}
	return "@types/" + name
}

func resolvePackageDeclaration(root, subpath string) string {
	pkg := readPackageManifest(root)
	if path := declarationPathFromExports(root, pkg.Exports, subpath); path != "" {
		return path
	}
	if subpath != "" {
		return declarationFile(filepath.Join(root, filepath.FromSlash(subpath)))
	}
	for _, entry := range []string{pkg.Types, pkg.Typings} {
		if entry != "" {
			if path := declarationFile(filepath.Join(root, filepath.FromSlash(entry))); path != "" {
				return path
			}
		}
	}
	if entry := resolvePackageAt(root, ""); entry != "" {
		if path := declarationFile(entry); path != "" {
			return path
		}
	}
	return declarationFile(root)
}

func declarationPathFromExports(root string, exports any, subpath string) string {
	if exports == nil {
		return ""
	}
	value := exports
	var replacement string
	entries, _ := exports.(map[string]any)
	if subpath == "" {
		if main, ok := entries["."]; ok {
			value = main
		}
	} else {
		key := "./" + subpath
		var exact bool
		value, exact = entries[key]
		if !exact {
			bestPrefix, bestSuffix := -1, -1
			for pattern, target := range entries {
				prefix, suffix, wildcard := strings.Cut(pattern, "*")
				if !wildcard || !strings.HasPrefix(key, prefix) || !strings.HasSuffix(key, suffix) ||
					len(key) < len(prefix)+len(suffix) {
					continue
				}
				if len(prefix) < bestPrefix || len(prefix) == bestPrefix && len(suffix) <= bestSuffix {
					continue
				}
				bestPrefix, bestSuffix = len(prefix), len(suffix)
				value, replacement = target, key[len(prefix):len(key)-len(suffix)]
			}
		}
	}
	for _, target := range declarationExportTargets(value, replacement) {
		path := filepath.Join(root, filepath.FromSlash(target))
		if regularFile(path) {
			return path
		}
	}
	return ""
}

func declarationExportTargets(value any, replacement string) []string {
	var targets []string
	switch value := value.(type) {
	case string:
		target := strings.ReplaceAll(value, "*", replacement)
		if strings.HasSuffix(target, ".d.ts") || strings.HasSuffix(target, ".d.mts") || strings.HasSuffix(target, ".d.cts") {
			return []string{target}
		}
		extension := filepath.Ext(target)
		stem := strings.TrimSuffix(target, extension)
		switch extension {
		case ".mjs":
			return []string{stem + ".d.mts", stem + ".d.ts"}
		case ".cjs":
			return []string{stem + ".d.cts", stem + ".d.ts"}
		case ".js":
			return []string{stem + ".d.ts"}
		}
	case []any:
		for _, item := range value {
			targets = append(targets, declarationExportTargets(item, replacement)...)
		}
	case map[string]any:
		for _, condition := range []string{"types", "import", "default", "require", "browser", "node"} {
			targets = append(targets, declarationExportTargets(value[condition], replacement)...)
		}
	}
	return targets
}
