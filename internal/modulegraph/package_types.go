package modulegraph

import (
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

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

type declarationKey struct {
	path string
	name string
}

type exportedDeclaration struct {
	node     syntax.Node
	program  *syntax.Program
	typeOnly bool
}

func (sources declarationSources) exportedDeclaration(path, name string, visiting map[declarationKey]bool) exportedDeclaration {
	if path == "" {
		return exportedDeclaration{}
	}
	key := declarationKey{moduleIdentity(path), name}
	if visiting[key] {
		return exportedDeclaration{}
	}
	program := sources.program(path)
	if program == nil {
		return exportedDeclaration{}
	}
	visiting[key] = true
	defer delete(visiting, key)

	var reexports []*syntax.Export
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Export)
		if !ok || decl.NamespaceExport != nil {
			continue
		}
		if declared := declarationName(decl.Declaration); declared != "" &&
			(decl.Default && name == "default" || !decl.Default && name == declared) {
			return exportedDeclaration{decl.Declaration, program, decl.TypeOnly}
		}
		source := decl.Path()
		if decl.ExportAll && name != "default" {
			reexports = append(reexports, decl)
		}
		if decl.Specifiers == nil {
			continue
		}
		for _, binding := range *decl.Specifiers {
			if binding.Exported.Name != name {
				continue
			}
			var found exportedDeclaration
			if source != "" {
				found = sources.exportedDeclaration(declarationEntry(path, source), binding.LocalName(), visiting)
			} else {
				found = sources.localDeclaration(path, program, binding.LocalName(), visiting)
			}
			found.typeOnly = found.typeOnly || decl.TypeOnly || binding.TypeOnly
			return found
		}
	}
	var exported exportedDeclaration
	for _, decl := range reexports {
		if other := sources.exportedDeclaration(declarationEntry(path, decl.Path()), name, visiting); other.node != nil {
			other.typeOnly = other.typeOnly || decl.TypeOnly
			if exported.node != nil {
				if other.node != exported.node {
					return exportedDeclaration{}
				}
				other.typeOnly = other.typeOnly && exported.typeOnly
			}
			exported = other
		}
	}
	return exported
}

func (sources declarationSources) localDeclaration(path string, program *syntax.Program, name string, visiting map[declarationKey]bool) exportedDeclaration {
	for _, statement := range program.Body {
		if declared, ok := statement.(*syntax.Export); ok {
			statement = declared.Declaration
		}
		if declarationName(statement) == name {
			return exportedDeclaration{node: statement, program: program}
		}
		if imported, ok := statement.(*syntax.Import); ok {
			for _, specifier := range imported.Specifiers {
				if specifier.BoundName().Name == name {
					found := sources.exportedDeclaration(declarationEntry(path, imported.Path()), specifier.Imported.Name, visiting)
					found.typeOnly = found.typeOnly || imported.TypeOnly || specifier.TypeOnly
					return found
				}
			}
		}
	}
	return exportedDeclaration{}
}

func declarationName(node syntax.Node) string {
	switch declaration := node.(type) {
	case *syntax.Class:
		return declaration.Name.Name
	case *syntax.TypeAlias:
		return declaration.Name.Name
	case *syntax.Interface:
		return declaration.Name.Name
	}
	return ""
}

func declarationEntry(importer, specifier string) string {
	if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") {
		return declarationFile(filepath.Join(filepath.Dir(importer), filepath.FromSlash(specifier)))
	}
	return findPackageEntry(importer, specifier, resolvePackageDeclaration)
}

func isPublicClass(class *syntax.Class) bool {
	if class.Abstract {
		return false
	}
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" &&
			(method.AccessModifier == "private" || method.AccessModifier == "protected") {
			return false
		}
	}
	return true
}
