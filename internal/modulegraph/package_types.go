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
	extensions := []string{".d.ts", ".d.mts", ".d.cts"}
	switch filepath.Ext(path) {
	case ".mjs", ".mts":
		extensions = []string{".d.mts", ".d.ts", ".d.cts"}
	case ".cjs", ".cts":
		extensions = []string{".d.cts", ".d.ts", ".d.mts"}
	}
	for _, extension := range extensions {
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
		for _, extension := range extensions {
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
	node      syntax.Node
	program   *syntax.Program
	path      string
	namespace string
	typeOnly  bool
}

func (d exportedDeclaration) exists() bool {
	return d.node != nil || d.namespace != ""
}

func (sources *declarationSources) exportedDeclaration(path, name string, visiting map[declarationKey]bool) exportedDeclaration {
	if path == "" {
		return exportedDeclaration{}
	}
	key := declarationKey{sources.identity(path), name}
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
		if !ok {
			if strings.EqualFold(filepath.Ext(path), ".vx") && declaresName(statement, name) {
				return exportedDeclaration{node: statement, program: program, path: path}
			}
			continue
		}
		source := decl.Path()
		if decl.NamespaceExport != nil {
			if decl.ExportAll && name == decl.NamespaceExport.Name {
				return exportedDeclaration{namespace: sources.declarationEntry(path, source), typeOnly: decl.TypeOnly}
			}
			continue
		}
		if decl.Default && name == "default" && declarationName(decl.Declaration) != "" ||
			!decl.Default && declaresName(decl.Declaration, name) {
			return exportedDeclaration{node: decl.Declaration, program: program, path: path, typeOnly: decl.TypeOnly}
		}
		if expression, ok := decl.Declaration.(*syntax.Expression); ok && decl.Default && name == "default" {
			if local, ok := expression.Expression.(*syntax.Identifier); ok {
				return sources.localDeclaration(path, program, local.Name, visiting)
			}
		}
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
				found = sources.exportedDeclaration(sources.declarationEntry(path, source), binding.LocalName(), visiting)
			} else {
				found = sources.localDeclaration(path, program, binding.LocalName(), visiting)
			}
			found.typeOnly = found.typeOnly || decl.TypeOnly || binding.TypeOnly
			return found
		}
	}
	var exported exportedDeclaration
	for _, decl := range reexports {
		if other := sources.exportedDeclaration(sources.declarationEntry(path, decl.Path()), name, visiting); other.exists() {
			other.typeOnly = other.typeOnly || decl.TypeOnly
			if exported.exists() {
				if other.node != exported.node || other.namespace != exported.namespace {
					return exportedDeclaration{}
				}
				other.typeOnly = other.typeOnly && exported.typeOnly
			}
			exported = other
		}
	}
	return exported
}

func (sources *declarationSources) localDeclaration(path string, program *syntax.Program, name string, visiting map[declarationKey]bool) exportedDeclaration {
	for _, statement := range program.Body {
		if declared, ok := statement.(*syntax.Export); ok {
			statement = declared.Declaration
		}
		if declaresName(statement, name) {
			return exportedDeclaration{node: statement, program: program, path: path}
		}
		if imported, ok := statement.(*syntax.Import); ok {
			if imported.NamespaceImport != nil && imported.NamespaceImport.Name == name {
				return exportedDeclaration{namespace: sources.declarationEntry(path, imported.Path()), typeOnly: imported.TypeOnly}
			}
			if imported.DefaultImport != nil && imported.DefaultImport.Name == name {
				found := sources.exportedDeclaration(sources.declarationEntry(path, imported.Path()), "default", visiting)
				found.typeOnly = found.typeOnly || imported.TypeOnly
				return found
			}
			for _, specifier := range imported.Specifiers {
				if specifier.BoundName().Name == name {
					found := sources.exportedDeclaration(sources.declarationEntry(path, imported.Path()), specifier.Imported.Name, visiting)
					found.typeOnly = found.typeOnly || imported.TypeOnly || specifier.TypeOnly
					return found
				}
			}
		}
	}
	return exportedDeclaration{}
}

func declaresName(node syntax.Node, name string) bool {
	if variable, ok := node.(*syntax.Variable); ok {
		for _, binding := range variable.BindingIdentifiers() {
			if binding.Name == name {
				return true
			}
		}
		return false
	}
	return declarationName(node) == name
}

func declarationName(node syntax.Node) string {
	switch declaration := node.(type) {
	case *syntax.Class:
		return declaration.Name.Name
	case *syntax.Function:
		return declaration.Name.Name
	case *syntax.TypeAlias:
		return declaration.Name.Name
	case *syntax.Interface:
		return declaration.Name.Name
	case *syntax.Enum:
		return declaration.Name.Name
	case *syntax.Namespace:
		if len(declaration.Names) != 0 {
			return declaration.Names[0].Name
		}
	}
	return ""
}

func (sources *declarationSources) declarationEntry(importer, specifier string) string {
	key := declarationKey{filepath.Dir(importer), specifier}
	if entry, found := sources.entries[key]; found {
		return entry
	}
	entry := resolveDeclarationEntry(importer, specifier)
	sources.entries[key] = entry
	return entry
}

func resolveDeclarationEntry(importer, specifier string) string {
	if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") {
		target := filepath.Join(filepath.Dir(importer), filepath.FromSlash(specifier))
		if declaration := declarationFile(target); declaration != "" {
			return declaration
		}
		return asModulePath(target)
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
