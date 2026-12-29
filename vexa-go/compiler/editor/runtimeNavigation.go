package editor

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var runtimeDeclarationFiles = map[string]func() string{
	"es2025.d.ts": sync.OnceValue(func() string {
		return locateRuntimeDeclarationFile("es2025.d.ts", vexascript.ECMAScriptDeclarations)
	}),
	"vexascript.d.vx": sync.OnceValue(func() string {
		return locateRuntimeDeclarationFile("vexascript.d.vx", vexascript.RuntimeDeclarations)
	}),
	"dom.d.ts": sync.OnceValue(func() string {
		return locateRuntimeDeclarationFile("dom.d.ts", vexascript.DOMDeclarations)
	}),
}

func locateRuntimeDeclarationFile(name, text string) string {
	var candidates []string
	if _, source, _, ok := runtime.Caller(0); ok && filepath.IsAbs(source) {
		candidates = append(candidates, filepath.Join(filepath.Dir(source), "..", "..", "..", "vexa-ts", "compiler", "runtime", name))
	}
	if executable, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(executable), name))
	}
	for _, path := range candidates {
		if contents, err := os.ReadFile(path); err == nil && string(contents) == text {
			return path
		}
	}
	root, err := os.MkdirTemp("", "vexa-runtime-declarations-")
	if err != nil {
		return ""
	}
	path := filepath.Join(root, name)
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		_ = os.Remove(root)
		return ""
	}
	return path
}

func runtimeLocation(declaration analysis.RuntimeDeclarationLocation) *Location {
	if resolve := runtimeDeclarationFiles[declaration.FileName]; resolve != nil {
		if path := resolve(); path != "" {
			return &Location{URI(path), FromSourceRange(declaration.Range)}
		}
	}
	return nil
}

func (d *Document) runtimeTypeDefinition(pos Position) *Location {
	if d.Analysis == nil || d.Program == nil {
		return nil
	}
	var result *Location
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		for _, annotation := range typeAnnotations(node) {
			if annotation == nil || !LSPRange(annotation).contains(pos) {
				continue
			}
			if token, found := d.Program.TypeIdentifierAt(annotation.Range, pos.Line, pos.Character); found {
				if declaration, known := d.Analysis.RuntimeTypeDeclaration(token.Value.String(), token.Range.Start.Offset); known {
					result = runtimeLocation(declaration)
				}
			}
		}
		return result == nil
	}, nil)
	return result
}

func typeAnnotations(node syntax.Node) []*syntax.Identifier {
	switch node := node.(type) {
	case *syntax.Variable:
		return []*syntax.Identifier{node.TypeAnnotation, node.ReceiverType}
	case *syntax.Parameter:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.PrimaryParameter:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.Field:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.InterfaceProperty:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.Function:
		return []*syntax.Identifier{node.ReturnType, node.ReceiverType}
	case *syntax.Method:
		return []*syntax.Identifier{node.ReturnType}
	case *syntax.InterfaceMethod:
		return []*syntax.Identifier{node.ReturnType}
	case *syntax.Class:
		return append([]*syntax.Identifier{node.ExtendsType}, node.ImplementsTypes...)
	case *syntax.Interface:
		return node.ExtendsTypes
	case *syntax.TypeParameter:
		return []*syntax.Identifier{node.Constraint, node.DefaultType}
	case *syntax.TypeAlias:
		return []*syntax.Identifier{node.TargetType}
	case *syntax.Assertion:
		return []*syntax.Identifier{node.TypeAnnotation}
	default:
		return nil
	}
}

func (d *Document) runtimeMemberDefinition(pos Position) *Location {
	if d.Analysis == nil {
		return nil
	}
	if member := d.memberAt(pos); member != nil {
		if declaration, ok := d.Analysis.RuntimeMemberDeclaration(member); ok {
			return runtimeLocation(declaration)
		}
	}
	return nil
}

func (d *Document) runtimeConstructorNavigation(pos Position) *callNavigation {
	if d.Analysis == nil || d.Program == nil {
		return nil
	}
	var result *callNavigation
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		var callee syntax.Node
		var argumentCount int
		switch node := node.(type) {
		case *syntax.Call:
			if d.Analysis.ImplicitConstructors[node] {
				callee, argumentCount = node.Callee, len(node.Args)
			}
		case *syntax.New:
			callee, argumentCount = node.Callee, len(node.Args)
		}
		if callee != nil && LSPRange(callee).contains(pos) {
			if signature, declaration, found := d.Analysis.RuntimeConstructorDeclaration(callee, argumentCount); found {
				if location := runtimeLocation(declaration); location != nil {
					result = &callNavigation{
						location:      *location,
						label:         "new " + signature.Name + "(" + strings.Join(signature.Parameters, ", ") + "): " + signature.ReturnType,
						documentation: readDocumentation(signature.Comments),
						span:          LSPRange(callee),
					}
				}
			}
		}
		return result == nil
	}, nil)
	return result
}
