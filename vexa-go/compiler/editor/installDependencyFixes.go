package editor

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

const InstallDependenciesCommand = "vexa.installDependencies"

type DependencyInstallTarget struct {
	PackageRoot string `json:"packageRoot"`
	PackageName string `json:"packageName"`
}

func (d *Document) DependencyActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Program == nil || len(diagnostics) == 0 {
		return nil
	}
	path, ok := FilePath(d.URI)
	if !ok {
		return nil
	}
	var actions []CodeAction
	seen := make(map[DependencyInstallTarget]bool)
	for _, statement := range d.Program.Body {
		imported, ok := statement.(*syntax.Import)
		if !ok {
			continue
		}
		span := LSPRange(imported.From)
		diagnostic := slices.IndexFunc(diagnostics, func(candidate ActionDiagnostic) bool {
			return candidate.Code == analysis.CodeImportModuleNotFound && candidate.Range == span
		})
		if diagnostic < 0 {
			continue
		}
		name := dependencyName(imported.Path())
		if name == "" {
			continue
		}
		root := declaringPackageRoot(filepath.Dir(path), name)
		target := DependencyInstallTarget{PackageRoot: root, PackageName: name}
		if root == "" || seen[target] {
			continue
		}
		seen[target] = true
		title := fmt.Sprintf("Run 'npm install' for '%s'", name)
		action := CodeAction{Title: title, Kind: CodeActionKindQuickFix, Command: &CodeActionCommand{
			Title: title, Command: InstallDependenciesCommand, Arguments: []DependencyInstallTarget{target},
		}}
		action.Diagnostics = append(action.Diagnostics, diagnostics[diagnostic].wire)
		actions = append(actions, action)
	}
	return actions
}

func dependencyName(specifier string) string {
	if specifier == "" || strings.HasPrefix(specifier, ".") || strings.HasPrefix(specifier, "/") || strings.HasPrefix(specifier, "node:") {
		return ""
	}
	first, rest, scoped := strings.Cut(specifier, "/")
	if strings.HasPrefix(first, "@") {
		second, _, _ := strings.Cut(rest, "/")
		if !scoped || second == "" {
			return ""
		}
		return first + "/" + second
	}
	return first
}

func declaringPackageRoot(directory, name string) string {
	for {
		if declared, err := project.DeclaresDependency(directory, name); err == nil && declared {
			return directory
		}
		parent := filepath.Dir(directory)
		if parent == directory {
			return ""
		}
		directory = parent
	}
}
