package modulegraph

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type packageTypes map[string]*syntax.Program

// PackageImports loads package type information for a single-file build.
func PackageImports(importer string, program *syntax.Program) map[string]analysis.ImportedType {
	types := make(packageTypes)
	result := make(map[string]analysis.ImportedType)
	for _, statement := range program.Body {
		if decl, ok := statement.(*syntax.Import); ok {
			types.addImports(importer, decl, result)
		}
	}
	return result
}

// addImports resolves package constructors for calls written in VexaScript.
func (types packageTypes) addImports(importer string, decl *syntax.Import, result map[string]analysis.ImportedType) {
	extension := strings.ToLower(filepath.Ext(importer))
	if extension == ".ts" || extension == ".tsx" || decl.TypeOnly ||
		len(decl.Specifiers) == 0 {
		return
	}
	specifier := decl.Path()
	if isNodeBuiltin(specifier) || strings.HasPrefix(specifier, ".") || filepath.IsAbs(specifier) {
		return
	}
	entry := findPackageEntry(importer, specifier, resolvePackageDeclaration)
	if entry == "" {
		return
	}
	for _, name := range decl.Specifiers {
		if name.TypeOnly || name.BoundName().Name != name.Imported.Name {
			continue
		}
		class := types.exportedClass(entry, name.Imported.Name, make(map[declarationKey]bool))
		if class != nil && class.Name.Name == name.Imported.Name {
			result[name.Imported.Name] = analysis.ImportedType{Class: true, Type: class.Name.Name}
		}
	}
}

func resolvePackageDeclaration(root, subpath string) string {
	pkg := readPackageManifest(root)
	entry := pkg.Types
	if entry == "" {
		entry = pkg.Typings
	}
	exports, _ := pkg.Exports.(map[string]any)
	if subpath != "" {
		entry = declarationExport(exports["./"+subpath])
	} else if target := declarationExport(exports["."]); target != "" {
		entry = target
	} else if target := declarationExport(exports); target != "" {
		entry = target
	}
	if entry != "" {
		if path := declarationFile(filepath.Join(root, filepath.FromSlash(entry))); path != "" {
			return path
		}
	}
	if subpath != "" {
		return declarationFile(filepath.Join(root, filepath.FromSlash(subpath)))
	}
	if entry := resolvePackageAt(root, ""); entry != "" {
		if path := declarationFile(entry); path != "" {
			return path
		}
	}
	return declarationFile(root)
}

func declarationExport(value any) string {
	conditions, _ := value.(map[string]any)
	if target, ok := conditions["types"].(string); ok {
		return target
	}
	return ""
}

func declarationFile(path string) string {
	for _, extension := range []string{".d.ts", ".d.mts", ".d.cts"} {
		if strings.HasSuffix(path, extension) && regularFile(path) {
			return path
		}
	}
	base := path
	switch filepath.Ext(path) {
	case ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts":
		base = strings.TrimSuffix(path, filepath.Ext(path))
	}
	for _, base := range []string{base, filepath.Join(path, "index")} {
		for _, extension := range []string{".d.ts", ".d.mts", ".d.cts"} {
			if candidate := base + extension; regularFile(candidate) {
				return candidate
			}
		}
	}
	return ""
}

func (types packageTypes) program(path string) *syntax.Program {
	if program, cached := types[path]; cached {
		return program
	}
	var program *syntax.Program
	if source, err := os.ReadFile(path); err == nil {
		program, _ = syntax.Parse(string(source), lexer.Options{TypeScript: true})
	}
	types[path] = program
	return program
}

type declarationKey struct {
	path string
	name string
}

func (types packageTypes) exportedClass(path, name string, visiting map[declarationKey]bool) *syntax.Class {
	if path == "" {
		return nil
	}
	key := declarationKey{path, name}
	if visiting[key] {
		return nil
	}
	program := types.program(path)
	if program == nil {
		return nil
	}
	visiting[key] = true
	defer delete(visiting, key)

	var reexports []string
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Export)
		if !ok || decl.TypeOnly || decl.NamespaceExport != nil {
			continue
		}
		if class, ok := decl.Declaration.(*syntax.Class); ok {
			if decl.Default && name == "default" || !decl.Default && name == class.Name.Name {
				return publicClass(class)
			}
		}
		source := decl.Path()
		if decl.ExportAll && name != "default" {
			reexports = append(reexports, source)
		}
		if decl.Specifiers == nil {
			continue
		}
		for _, binding := range *decl.Specifiers {
			if binding.TypeOnly || binding.Exported.Name != name {
				continue
			}
			if source != "" {
				return types.exportedClass(relativeDeclaration(path, source), binding.LocalName(), visiting)
			}
			for _, statement := range program.Body {
				if class, ok := statement.(*syntax.Class); ok && class.Name.Name == binding.LocalName() {
					return publicClass(class)
				}
			}
			return nil
		}
	}
	var exported *syntax.Class
	for _, source := range reexports {
		if other := types.exportedClass(relativeDeclaration(path, source), name, visiting); other != nil {
			if exported != nil && other != exported {
				return nil
			}
			exported = other
		}
	}
	return exported
}

func relativeDeclaration(importer, specifier string) string {
	if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") {
		return declarationFile(filepath.Join(filepath.Dir(importer), filepath.FromSlash(specifier)))
	}
	return ""
}

func publicClass(class *syntax.Class) *syntax.Class {
	if class.Abstract {
		return nil
	}
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" &&
			(method.AccessModifier == "private" || method.AccessModifier == "protected") {
			return nil
		}
	}
	return class
}
