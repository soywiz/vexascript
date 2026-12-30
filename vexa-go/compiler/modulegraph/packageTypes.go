package modulegraph

import (
	"iter"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// PackageExport describes a declaration available through a package's public entry.
type PackageExport struct {
	Name        string
	Declaration syntax.Node
	TypeOnly    bool
}

// DependencyExports finds importable symbols in installed and ambient modules
// configured for the current source file.
func DependencyExports(importer string, imports map[string]bool, matches func(string) bool) iter.Seq2[string, PackageExport] {
	return func(yield func(string, PackageExport) bool) {
		sources := newDeclarationSources()
		packages := make(map[string]bool)
		for specifier := range imports {
			if !strings.HasPrefix(specifier, ".") && !filepath.IsAbs(specifier) {
				packages[specifier] = true
			}
		}
		_, dependencies := project.RuntimeDependencies(filepath.Dir(importer))
		for _, dependency := range dependencies {
			if !strings.HasPrefix(dependency.Name, "@types/") {
				packages[dependency.Name] = true
			}
		}
		for specifier := range packages {
			for _, entry := range sources.packageExports(importer, specifier, matches) {
				if !yield(specifier, entry) {
					return
				}
			}
		}
		for specifier, program := range sources.projectAmbientTypes(importer).modules {
			for _, statement := range program.Body {
				node := statement
				if exported, ok := statement.(*syntax.Export); ok {
					node = exported.Declaration
				}
				for _, name := range declaredNames(node) {
					if matches(name.Name) && !yield(specifier, PackageExport{Name: name.Name, Declaration: node}) {
						return
					}
				}
			}
		}
	}
}

func (sources *declarationSources) packageExports(importer, specifier string, matches func(string) bool) []PackageExport {
	entry := sources.declarationEntry(importer, specifier)
	if entry == "" {
		return nil
	}
	names := make(map[string]bool)
	sources.exportNames(entry, names, make(map[string]bool))
	var exports []PackageExport
	for name := range names {
		if !matches(name) {
			continue
		}
		found := sources.exportedDeclaration(entry, name, make(map[declarationKey]bool))
		if found.node != nil {
			exports = append(exports, PackageExport{name, found.node, found.typeOnly})
		}
	}
	return exports
}

func declaredNames(node syntax.Node) []*syntax.Identifier {
	if variable, ok := node.(*syntax.Variable); ok {
		return variable.BindingIdentifiers()
	}
	if name := declarationIdentifier(node); name != nil {
		return []*syntax.Identifier{name}
	}
	return nil
}

func (sources *declarationSources) exportNames(path string, names, visited map[string]bool) {
	if path == "" || visited[sources.identity(path)] {
		return
	}
	visited[sources.identity(path)] = true
	program := sources.program(path)
	if program == nil {
		return
	}
	for _, statement := range program.Body {
		exported, ok := statement.(*syntax.Export)
		if !ok || exported.Default {
			continue
		}
		if exported.Specifiers != nil {
			for _, item := range *exported.Specifiers {
				names[item.Exported.Name] = true
			}
		}
		for _, name := range declaredNames(exported.Declaration) {
			names[name.Name] = true
		}
		if exported.ExportAll && exported.NamespaceExport == nil {
			sources.exportNames(sources.declarationEntry(path, exported.Path()), names, visited)
		}
	}
}

func packageDeclarationEntry(importer, specifier string) string {
	if path := findPackageEntry(importer, specifier, resolvePackageDeclaration); path != "" || strings.HasPrefix(specifier, "@types/") {
		return path
	}
	// DefinitelyTyped publishes @scope/name as @types/scope__name.
	if scoped, ok := strings.CutPrefix(specifier, "@"); ok {
		specifier = strings.Replace(scoped, "/", "__", 1)
	}
	return findPackageEntry(importer, "@types/"+specifier, resolvePackageDeclaration)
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
	node          syntax.Node
	location      syntax.Node
	program       *syntax.Program
	path          string
	namespace     string
	namespaceBody *syntax.Program
	ambientModule string
	localName     bool
	typeOnly      bool
}

func (d exportedDeclaration) exists() bool {
	return d.node != nil || d.namespace != "" || d.namespaceBody != nil
}

func (sources *declarationSources) exportedDeclaration(path, name string, visiting map[declarationKey]bool) exportedDeclaration {
	// Nested lookups can depend on the re-export cycle currently being visited.
	if sources.editorExports == nil || len(visiting) != 0 {
		return sources.findExport(path, name, visiting)
	}
	key := declarationKey{path, name}
	if decl, ok := sources.editorExports[key]; ok {
		return decl
	}
	decl := sources.findExport(path, name, visiting)
	if sources.cacheLookup(decl, len(sources.editorExports)) {
		sources.editorExports[key] = decl
	}
	return decl
}

func (sources *declarationSources) findExport(path, name string, visiting map[declarationKey]bool) exportedDeclaration {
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
	var local exportedDeclaration
	implicitExports := strings.EqualFold(filepath.Ext(path), ".vx")
	for index, statement := range program.Body {
		decl, ok := statement.(*syntax.Export)
		if !ok {
			if !sources.navigation && !implicitExports {
				continue
			}
			if identifier := declaredIdentifier(statement, name); identifier != nil {
				if sources.navigation {
					if !local.exists() {
						local = exportedDeclaration{node: statement, location: identifier, program: program, path: path}
					}
				} else {
					return exportedDeclaration{node: statement, location: identifier, program: program, path: path}
				}
			}
			continue
		}
		source := decl.Path()
		if decl.NamespaceExport != nil {
			if decl.ExportAll && name == decl.NamespaceExport.Name {
				return exportedDeclaration{namespace: sources.declarationEntry(path, source), location: decl.NamespaceExport, path: path, typeOnly: decl.TypeOnly}
			}
			continue
		}
		if name == "default" && decl.Default {
			if expression, ok := decl.Declaration.(*syntax.Expression); ok {
				if localName, ok := expression.Expression.(*syntax.Identifier); ok {
					found := sources.localDeclaration(path, program, localName.Name, visiting)
					if decl.Assignment {
						for _, statement := range program.Body {
							if namespace, ok := statement.(*syntax.Namespace); ok && len(namespace.Names) == 1 && namespace.Names[0].Name == localName.Name {
								found.namespaceBody = &syntax.Program{Body: namespace.Body.Body}
							}
						}
					}
					if found.exists() || !sources.navigation {
						return found
					}
				}
			}
			if declarationIdentifier(decl.Declaration) != nil || sources.navigation {
				return exportedDeclaration{node: decl.Declaration, location: decl.Declaration, program: program, path: path, typeOnly: decl.TypeOnly}
			}
		}
		if identifier := declaredIdentifier(decl.Declaration, name); identifier != nil && (!decl.Default || sources.navigation) {
			found := exportedDeclaration{node: decl.Declaration, location: identifier, program: program, path: path, typeOnly: decl.TypeOnly}
			if _, interfaceDeclaration := decl.Declaration.(*syntax.Interface); interfaceDeclaration && !sources.navigation {
				for _, later := range program.Body[index+1:] {
					exported, ok := later.(*syntax.Export)
					if !ok || exported.Default {
						continue
					}
					if class, ok := exported.Declaration.(*syntax.Class); ok && class.Name.Name == name {
						return exportedDeclaration{node: class, location: class.Name, program: program, path: path, typeOnly: exported.TypeOnly}
					}
				}
			}
			return found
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
			if sources.preserveAliases && implicitExports && source != "" && binding.Local != nil {
				return exportedDeclaration{node: binding, location: binding.Exported, program: program, path: path, typeOnly: decl.TypeOnly || binding.TypeOnly}
			}
			var found exportedDeclaration
			if source != "" {
				found = sources.exportedDeclaration(sources.declarationEntry(path, source), binding.LocalName(), visiting)
			} else {
				found = sources.localDeclaration(path, program, binding.LocalName(), visiting)
			}
			if sources.navigation && !found.exists() && found.location == nil {
				return exportedDeclaration{location: binding.LocalIdentifier(), path: path}
			}
			found.typeOnly = found.typeOnly || decl.TypeOnly || binding.TypeOnly
			return found
		}
	}
	var exported exportedDeclaration
	for _, decl := range reexports {
		if other := sources.exportedDeclaration(sources.declarationEntry(path, decl.Path()), name, visiting); other.exists() || (sources.navigation && other.location != nil) {
			if sources.navigation {
				return other
			}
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
	if sources.navigation {
		return local
	}
	return exported
}

func (sources *declarationSources) localDeclaration(path string, program *syntax.Program, name string, visiting map[declarationKey]bool) exportedDeclaration {
	for _, statement := range program.Body {
		if declared, ok := statement.(*syntax.Export); ok {
			statement = declared.Declaration
		}
		if identifier := declaredIdentifier(statement, name); identifier != nil {
			return exportedDeclaration{node: statement, location: identifier, program: program, path: path, localName: true}
		}
		if imported, ok := statement.(*syntax.Import); ok {
			if imported.NamespaceImport != nil && imported.NamespaceImport.Name == name {
				if module := sources.projectAmbientTypes(path).module(imported.Path()); module != nil && !sources.navigation &&
					sources.importPaths(path).Mappings[imported.Path()] == "" {
					return exportedDeclaration{namespaceBody: module, location: imported.NamespaceImport, path: path, typeOnly: imported.TypeOnly, ambientModule: imported.Path()}
				}
				return exportedDeclaration{namespace: sources.declarationEntry(path, imported.Path()), location: imported.NamespaceImport, path: path, typeOnly: imported.TypeOnly}
			}
			if imported.DefaultImport != nil && imported.DefaultImport.Name == name {
				found := sources.exportedDeclaration(sources.declarationEntry(path, imported.Path()), "default", visiting)
				found.typeOnly = found.typeOnly || imported.TypeOnly
				return found
			}
			for _, specifier := range imported.Specifiers {
				if specifier.BoundName().Name == name {
					var found exportedDeclaration
					if module := sources.projectAmbientTypes(path).module(imported.Path()); module != nil && !sources.navigation &&
						sources.importPaths(path).Mappings[imported.Path()] == "" {
						found = nestedDeclaration(exportedDeclaration{path: path, program: module}, specifier.Imported.Name)
					} else {
						found = sources.exportedDeclaration(sources.declarationEntry(path, imported.Path()), specifier.Imported.Name, visiting)
					}
					found.typeOnly = found.typeOnly || imported.TypeOnly || specifier.TypeOnly
					return found
				}
			}
		}
	}
	return exportedDeclaration{}
}

func declaresName(node syntax.Node, name string) bool {
	return declaredIdentifier(node, name) != nil
}

func declaredIdentifier(node syntax.Node, name string) *syntax.Identifier {
	if variable, ok := node.(*syntax.Variable); ok {
		for _, binding := range variable.BindingIdentifiers() {
			if binding.Name == name {
				return binding
			}
		}
		return nil
	}
	if identifier := declarationIdentifier(node); identifier != nil && identifier.Name == name {
		return identifier
	}
	return nil
}

func declarationIdentifier(node syntax.Node) *syntax.Identifier {
	switch declaration := node.(type) {
	case *syntax.Class:
		return declaration.Name
	case *syntax.Function:
		return declaration.Name
	case *syntax.TypeAlias:
		return declaration.Name
	case *syntax.Interface:
		return declaration.Name
	case *syntax.Enum:
		return declaration.Name
	case *syntax.Namespace:
		if len(declaration.Names) != 0 {
			return declaration.Names[0]
		}
	}
	return nil
}

func (sources *declarationSources) declarationEntry(importer, specifier string) string {
	key := declarationKey{filepath.Dir(importer), specifier}
	if entry, found := sources.entries[key]; found {
		return entry
	}
	var entry string
	if sources.navigation {
		entry = sources.navigationEntry(importer, specifier)
	} else {
		paths := sources.importPaths(importer)
		relative := strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../")
		if relative && paths.Mappings[specifier] == "" {
			entry = declarationFile(importerPath(importer, specifier))
		}
		if entry == "" {
			entry, _ = sources.declarationImportEntry(importer, specifier, paths)
		}
		if entry == "" && relative {
			entry = asModulePath(importerPath(importer, specifier))
		}
	}
	sources.entries[key] = entry
	return entry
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
