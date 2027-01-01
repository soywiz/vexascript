// Package analysis resolves lexical bindings and primitive types for the Go compiler.
package analysis

import (
	"fmt"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// BundleDiagnostics keeps the diagnostics and extension exports used by a raw
// TypeScript module after its exported types have been collected.
func (r *Result) BundleDiagnostics() *Result {
	return &Result{
		Issues:                  r.Issues,
		CrossFileIssues:         r.CrossFileIssues,
		integerDivisionWarnings: r.integerDivisionWarnings,
		ImportedExtensions:      r.ImportedExtensions,
		ReexportedExtensions:    r.ReexportedExtensions,
		ExportedExtensions:      r.ExportedExtensions,
	}
}

func Analyze(program *syntax.Program, options Options) *Result {
	result := &Result{
		program:              program,
		skipTypeChecks:       true,
		exportTypesOnly:      options.ExportTypesOnly,
		domLibrary:           options.DOMLibrary,
		Types:                make(map[syntax.Node]string),
		typeMembers:          make(map[syntax.Node]typeMember),
		Bindings:             make(map[*syntax.Identifier]*Binding),
		Delegates:            make(map[*syntax.Variable]DelegateKind),
		imports:              options.Imports,
		ImplicitConstructors: make(map[*syntax.Call]bool),
		AutoAwaited:          make(map[syntax.Node]bool),
		AsyncForStatements:   make(map[*syntax.ForEach]bool),
		ReceiverNames:        make(map[*syntax.Identifier]string),
		staticOwners:         make(map[*Binding]string),
		Interfaces:           make(map[string]*syntax.Interface),
		classes:              make(map[string]classMembers),
		EnumReferences:       make(map[*syntax.Identifier]string),
		Enums:                make(map[string]*syntax.Enum),
		ReceiverBindings:     make(map[*Binding]*syntax.Arrow),
		OperatorCalls:        make(map[syntax.Node]OperatorCall),
		IndexReads:           make(map[*syntax.Member]Extension),
		IndexWrites:          make(map[*syntax.Binary]Extension),
		OverloadedFunctions:  make(map[*syntax.Function]string),
		OverloadedCalls:      make(map[*syntax.Call]Overload),
		ImportedOverloads:    make(map[*syntax.Identifier][]OverloadImport),
		overloads:            make(map[*Binding][]Overload),
		GetterCalls:          make(map[*syntax.Member]string),
		ExtensionCalls:       make(map[*syntax.Call]ExtensionCall),
		extensionMembers:     make(map[*syntax.Member]Extension),
		ExportedExtensions:   make(map[string][]*Extension),
		ReexportedExtensions: options.ReexportedExtensions,
		extensions:           make(map[string][]*Extension),
		ReceiverLambdas:      make(map[*syntax.Arrow]ReceiverLambda),
		ReceiverLabels:       make(map[*syntax.ReceiverLabel]*syntax.Arrow),
		implicitExtensions:   make(map[*Binding]implicitExtension),
		initializing:         make(map[*Binding]int),
	}
	if len(options.Extensions) != 0 {
		result.ImportedExtensions = make(map[string][]*Extension)
	}
	for _, extension := range options.Extensions {
		extension.imported = true
		result.installExtension(extension, false)
	}
	runtime := standardGlobals()
	if options.DOMLibrary {
		runtime = domGlobals()
	}
	globals := runtime.child()
	for _, name := range options.Globals {
		globals.names[name] = &Binding{Type: "any"}
	}
	if len(options.AmbientDeclarations) > 0 {
		globals.namedInterfaces = true
		globals.ambientOrigins = options.AmbientOrigins
		globals.ambientTypeImports = options.AmbientTypeImports
		result.statements(options.AmbientDeclarations, globals)
		result.Issues = nil
		clear(result.integerDivisionWarnings)
		clear(result.Bindings)
		clear(result.Types)
		clear(result.typeMembers)
		result.Calls = nil
	}
	file := globals.child()
	file.global = true
	file.sourcePath = options.SourcePath
	file.sourceProgram = program
	if options.TrackScopes {
		result.importTypeUses = make(map[*Binding]bool)
		result.scopedBindings = []scopedBindings{{scope: file, span: program.Location()}}
		result.objectValueTypes = make(map[*syntax.ObjectEntry]typeMember)
		result.objectTypes = make(map[*syntax.Object]typeMember)
	}
	result.installTypeImports(file, options.Types)
	file.lookupTypeModule = options.TypeModules
	for _, intrinsic := range options.JSXIntrinsicTypes {
		if declaration, ok := intrinsic.Declaration.(*syntax.Interface); ok {
			result.addJSXIntrinsicElements(declaration, file.importScope(intrinsic))
		}
	}
	result.experimentalDecorators = options.ExperimentalDecorators
	result.skipTypeChecks = options.SkipTypeChecks
	result.statements(program.Body, file)
	result.resolveGeneratorTypes()
	if !options.SkipTypeChecks && !program.TypeScript {
		result.checkDefiniteAssignments()
	}
	return result
}

func typeName(annotation *syntax.Identifier, fallback string) string {
	if annotation != nil {
		return annotation.Name
	}
	return fallback
}

func declaration(statement syntax.Node) syntax.Node {
	if export, ok := statement.(*syntax.Export); ok {
		return export.Declaration
	}
	return statement
}

// The use-site binding stores class methods. Projected types, including
// interface methods, carry the same declaration directly on the callee.
func (r *Result) getSelectedCallResolution(callee syntax.Node) (typeMember, *Binding) {
	if binding := r.Bindings[calleeIdentifier(callee)]; binding != nil && binding.overloaded && binding.methodOwner != nil {
		return typeMember{method: binding.Declaration, methodOwner: binding.methodOwner, scope: binding.declaredIn}, binding
	}
	return r.typeMembers[callee], nil
}

// ImportedClass returns the bound class declaration for a local import name.
func (r *Result) ImportedClass(name string) *syntax.Class {
	if info := r.imports[name].classInfo; info != nil {
		return info.Declaration
	}
	return nil
}

func (r *Result) ExportTypes(program *syntax.Program) map[string]ImportedType {
	result := make(map[string]ImportedType)
	for _, statement := range program.Body {
		if syntax.FilePrivate(statement) {
			continue
		}
		names := declarationNames(declaration(statement))
		for _, name := range names {
			if symbol := r.Bindings[name]; symbol != nil {
				imported := ImportedType{
					Type: symbol.Type, Function: symbol.Kind == "function", Class: symbol.Kind == "class",
					Overloads: r.overloads[symbol], member: symbol.member, resultShape: symbol.resultShape,
				}
				if info, ok := r.classes[symbol.Type]; imported.Class && ok {
					imported.classInfo = &info
				}
				result[name.Name] = imported
			}
		}
	}
	return result
}

func importedValueType(imported ImportedType) string {
	if imported.Type == "" {
		return "any"
	}
	return imported.Type
}

func (r *Result) addIssue(node syntax.Node, code, format string, args ...any) {
	if r.skipTypeChecks {
		return
	}
	r.Issues = append(r.Issues, Issue{Code: code, Message: fmt.Sprintf(format, args...), Range: node.Location()})
}
