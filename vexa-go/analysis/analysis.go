// Package analysis resolves lexical bindings and primitive types for the Go compiler.
package analysis

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/lexer"
	"github.com/soywiz/vexascript/vexa-go/syntax"
)

type ImportedType struct {
	Type      string
	Function  bool
	Class     bool
	classInfo *classMembers
	member    typeMember
	Overloads []Overload
}

type Options struct {
	Globals                []string
	Imports                map[string]ImportedType
	Extensions             []Extension
	Types                  map[string]TypeImport
	TypeModules            func(string) TypeImport
	AmbientDeclarations    []syntax.Node
	AmbientOrigins         map[syntax.Node]string
	AmbientTypeImports     func(syntax.Node) TypeImport
	DOMLibrary             bool
	JSXIntrinsicTypes      []TypeImport
	TrackScopes            bool
	SourcePath             string
	ExperimentalDecorators bool
	SkipTypeChecks         bool
	// ExportTypesOnly uses declared callable signatures where bodies cannot
	// change exported types. A checked bundle still checks those bodies.
	ExportTypesOnly bool
}

type Binding struct {
	// Keep primitive literals for contextual checks without narrowing the displayed type.
	constantLiteral  syntax.Node
	Name             *syntax.Identifier
	Declaration      syntax.Node
	Type             string
	Kind             string
	member           typeMember
	declaredIn       *scope
	methodOwner      *syntax.Class
	setter           *syntax.Method
	constructor      *syntax.InterfaceMethod
	valueConstructor *syntax.InterfaceMethod
	runtimeType      string
	unresolvedType   bool
	overloaded       bool
	runtimeInstance  bool
}

type Issue struct {
	Code        string
	Message     string
	Range       lexer.Range
	EditorRange *lexer.Range
	Data        any
	Warning     bool
	FullRange   bool
}

type Result struct {
	assignmentCounts        map[string]int
	integerDivisionWarnings map[*syntax.Binary]Issue
	program                 *syntax.Program
	experimentalDecorators  bool
	skipTypeChecks          bool
	exportTypesOnly         bool
	domLibrary              bool
	jsxIntrinsicElements    []typeField
	JSXElements             []*syntax.JSX
	scopedBindings          []scopedBindings
	LiteralContexts         []*syntax.Binary
	objectValueTypes        map[*syntax.ObjectEntry]typeMember
	objectTypes             map[*syntax.Object]typeMember
	Types                   map[syntax.Node]string
	typeMembers             map[syntax.Node]typeMember
	Bindings                map[*syntax.Identifier]*Binding
	Delegates               map[*syntax.Variable]DelegateKind
	Issues                  []Issue
	CrossFileIssues         []Issue
	imports                 map[string]ImportedType
	importTypeUses          map[*Binding]bool
	Calls                   []*syntax.Call
	BaseFactories           map[*syntax.Identifier]*syntax.Call
	ImplicitConstructors    map[*syntax.Call]bool
	AutoAwaited             map[syntax.Node]bool
	AsyncForStatements      map[*syntax.ForEach]bool
	ReceiverNames           map[*syntax.Identifier]string
	staticOwners            map[*Binding]string
	classes                 map[string]classMembers
	methodResults           map[*syntax.Method]string
	Interfaces              map[string]*syntax.Interface
	EnumReferences          map[*syntax.Identifier]string
	Enums                   map[string]*syntax.Enum
	enumIntegers            map[*syntax.Enumerator]enumInteger
	ReceiverBindings        map[*Binding]*syntax.Arrow
	OperatorCalls           map[syntax.Node]OperatorCall
	IndexReads              map[*syntax.Member]Extension
	IndexWrites             map[*syntax.Binary]Extension
	pureWriteTarget         syntax.Node
	OverloadedFunctions     map[*syntax.Function]string
	OverloadedCalls         map[*syntax.Call]Overload
	ImportedOverloads       map[*syntax.Identifier][]OverloadImport
	overloads               map[*Binding][]Overload
	GetterCalls             map[*syntax.Member]string
	ExtensionCalls          map[*syntax.Call]ExtensionCall
	extensionMembers        map[*syntax.Member]Extension
	ImportedExtensions      map[string][]Extension
	ExportedExtensions      map[string][]Extension
	extensions              map[string][]Extension
	ReceiverLambdas         map[*syntax.Arrow]ReceiverLambda
	ReceiverLabels          map[*syntax.ReceiverLabel]*syntax.Arrow
	implicitExtensions      map[*Binding]implicitExtension
	initializing            map[*Binding]int
	generators              []*yieldInference
	pendingYields           []yieldValidation
}

// BundleDiagnostics keeps the diagnostics and extension exports used by a raw
// TypeScript module after its exported types have been collected.
func (r *Result) BundleDiagnostics() *Result {
	return &Result{
		Issues:                  r.Issues,
		CrossFileIssues:         r.CrossFileIssues,
		integerDivisionWarnings: r.integerDivisionWarnings,
		ImportedExtensions:      r.ImportedExtensions,
		ExportedExtensions:      r.ExportedExtensions,
	}
}

type scope struct {
	parent                 *scope
	names                  map[string]*Binding
	futureBindings         map[string]*Binding
	narrowed               map[flowReference]typeMember
	classDeclarations      map[string]*classMembers
	namespaces             map[string]*namespaceMembers
	aliases                map[string]typeAlias
	arguments              map[string]typeMember
	imports                map[string]TypeImport
	lookupImport           func(string) TypeImport
	lookupTypeModule       func(string) TypeImport
	importedScopes         map[importedScopeKey]*scope
	lookupValue            func(string) ImportedType
	namedInterfaces        bool
	packageDependency      bool
	sourcePath             string
	hasArguments           bool
	functionDepth          int
	global                 bool
	synchronous            bool
	returns                returnContract
	control                controlFlowContext
	enclosingClass         *syntax.Class
	enclosingMethod        *syntax.Method
	declaredTypeParameters []*syntax.TypeParameter
	annotations            map[string]*syntax.AnnotationStatement
	ambientOrigins         map[syntax.Node]string
	ambientTypeImports     func(syntax.Node) TypeImport
	sourceProgram          *syntax.Program
}

func (s *scope) child() *scope {
	return &scope{parent: s, names: make(map[string]*Binding), functionDepth: s.functionDepth, hasArguments: s.hasArguments, synchronous: s.synchronous, returns: s.returns, control: s.control}
}

func (s *scope) lookup(name string) *Binding {
	for current := s; current != nil; current = current.parent {
		if binding := current.names[name]; binding != nil {
			return binding
		}
		if s.functionDepth > current.functionDepth {
			if binding := current.futureBindings[name]; binding != nil {
				return binding
			}
		}
	}
	return nil
}

func (s *scope) annotationType(annotation *syntax.Identifier, fallback string) string {
	if annotation == nil {
		return fallback
	}
	return s.resolveType(annotation.Name)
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
		ExportedExtensions:   make(map[string][]Extension),
		extensions:           make(map[string][]Extension),
		ReceiverLambdas:      make(map[*syntax.Arrow]ReceiverLambda),
		ReceiverLabels:       make(map[*syntax.ReceiverLabel]*syntax.Arrow),
		implicitExtensions:   make(map[*Binding]implicitExtension),
		initializing:         make(map[*Binding]int),
	}
	if len(options.Extensions) != 0 {
		result.ImportedExtensions = make(map[string][]Extension)
	}
	for _, extension := range options.Extensions {
		extension.imported = true
		result.ImportedExtensions[extension.Name] = append(result.ImportedExtensions[extension.Name], extension)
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

func (r *Result) bind(s *scope, name *syntax.Identifier, declaration syntax.Node, kind, valueType string) *Binding {
	binding := s.names[name.Name]
	if binding == nil {
		binding = s.futureBindings[name.Name]
	}
	if binding == nil || binding.Name != name || binding.Declaration != declaration {
		binding = &Binding{Name: name, Declaration: declaration, declaredIn: s}
	}
	s.names[name.Name] = binding
	delete(s.futureBindings, name.Name)
	binding.Kind, binding.Type = kind, valueType
	r.Bindings[name] = binding
	return binding
}

func declaration(statement syntax.Node) syntax.Node {
	if export, ok := statement.(*syntax.Export); ok {
		return export.Declaration
	}
	return statement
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
		names := declarationNames(declaration(statement))
		for _, name := range names {
			if symbol := r.Bindings[name]; symbol != nil {
				imported := ImportedType{
					Type: symbol.Type, Function: symbol.Kind == "function", Class: symbol.Kind == "class",
					Overloads: r.overloads[symbol], member: symbol.member,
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

func (r *Result) statements(body []syntax.Node, s *scope) {
	if !r.skipTypeChecks {
		r.checkDuplicateDeclarations(body, s)
	}
	for _, statement := range body {
		switch node := declaration(statement).(type) {
		case *syntax.Namespace:
			s.registerNamespace(node, declarationModule(s.ambientOrigin(node)))
		case *syntax.TypeAlias:
			s.defineAlias(node.Name.Name, node)
		case *syntax.AnnotationStatement:
			if !r.skipTypeChecks {
				if s.annotations == nil {
					s.annotations = make(map[string]*syntax.AnnotationStatement)
				}
				s.annotations[node.Name.Name] = node
			}
		case *syntax.Interface:
			r.Interfaces[node.Name.Name] = node
			if !s.namedInterfaces || s.aliases[node.Name.Name].object == nil {
				s.setAlias(node.Name.Name, interfaceAlias(node, s))
			}
		case *syntax.Enum:
			r.Enums[node.Name.Name] = node
		}
	}
	// Function declarations are visible throughout their lexical scope.
	for _, node := range body {
		switch statement := declaration(node).(type) {
		case *syntax.Class:
			r.declareClass(statement, s)
			r.registerClassOperators(statement)
		case *syntax.Variable:
			if statement.ReceiverType == nil {
				for _, declarator := range statement.Declarators() {
					for _, name := range syntax.BindingIdentifiers(declarator.Name) {
						if s.names[name.Name] != nil || s.futureBindings[name.Name] != nil {
							continue
						}
						valueType := s.ambientDeclarationScope(declarator).annotationType(declarator.TypeAnnotation, "any")
						if s.global {
							r.bind(s, name, declarator, declarator.DeclarationKind, valueType)
							continue
						}
						if s.futureBindings == nil {
							s.futureBindings = make(map[string]*Binding)
						}
						s.futureBindings[name.Name] = &Binding{Name: name, Declaration: declarator, Kind: declarator.DeclarationKind, Type: valueType, declaredIn: s}
					}
				}
			}
		case *syntax.Function:
			if statement.ReceiverType != nil {
				r.registerFunctionExtension(statement, s)
			} else {
				result := s.annotationType(statement.ReturnType, "any")
				prior := s.names[statement.Name.Name]
				binding := r.bind(s, statement.Name, statement, "function", callableResult(result, statement.Async || statement.Sync, statement.Generator))
				binding.overloaded = prior != nil && prior.Kind == "function"
			}
		}
	}
	r.declareOverloads(body, s)
	for _, node := range body {
		r.statement(declaration(node), s)
	}
	if !r.skipTypeChecks {
		for _, statement := range body {
			if exported, ok := statement.(*syntax.Export); ok {
				r.checkLocalExport(exported, s)
			}
		}
	}
}

func importedValueType(imported ImportedType) string {
	if imported.Type == "" {
		return "any"
	}
	return imported.Type
}

func (r *Result) statement(node syntax.Node, s *scope) {
	r.checkNodeAnnotations(node, s)
	switch node := node.(type) {
	case *syntax.Import:
		if node.DefaultImport != nil {
			r.bind(s, node.DefaultImport, node, "import", importedValueType(r.imports[node.DefaultImport.Name]))
		}
		if node.NamespaceImport != nil {
			r.bind(s, node.NamespaceImport, node, "import", importedValueType(r.imports[node.NamespaceImport.Name]))
		}
		for _, specifier := range node.Specifiers {
			name := specifier.BoundName()
			kind, valueType := "import", "any"
			imported, found := r.imports[name.Name]
			if found {
				valueType = imported.Type
				if imported.Function {
					kind = "function"
				} else if imported.Class {
					kind = "class"
					if info := imported.classInfo; info != nil {
						if r.classes[imported.Type].Declaration == nil {
							r.classes[imported.Type] = *info
							r.registerClassOperators(info.Declaration)
						}
						if name.Name != imported.Type {
							r.classes[name.Name] = *info
							valueType = name.Name
						}
					}
				} else if r.Enums[name.Name] != nil && strings.HasPrefix(valueType, "enum:") {
					valueType = "enum:" + name.Name
				}
			}
			if !found && !node.TypeOnly && !specifier.TypeOnly {
				if item := s.importedType(name.Name); item.ValueDeclaration != nil && item.ValueDeclaration.TypeAnnotation != nil {
					origin := s.importScope(item)
					imported.member = typeMember{name: item.ValueDeclaration.TypeAnnotation.Name, scope: origin}
					valueType = origin.resolveType(imported.member.name)
				}
			}
			binding := r.bind(s, name, node, kind, valueType)
			binding.member = imported.member
			if len(imported.Overloads) > 0 {
				r.bindOverloadImport(binding, imported.Overloads)
			}
		}
	case *syntax.Label:
		if s.control.label(node.Label.Name) != nil {
			r.addIssue(node.Label, "MYL2000", "Duplicate active statement label '%s'", node.Label.Name)
		}
		outer := s.control.labels
		s.control.labels = &controlFlowLabel{name: node.Label.Name, loop: labelsLoop(node.Body), outer: outer}
		r.statement(node.Body, s)
		s.control.labels = outer
	case *syntax.BranchStatement:
		r.checkControlBranch(node, s.control)
	case *syntax.Class:
		r.recordImportTypes(s, node.ExtendsType)
		r.recordImportTypes(s, node.ImplementsTypes...)
		r.recordImportTypes(s, node.ExtraExtendsTypes...)
		r.recordImportTypes(s, node.ExtraImplementsTypes...)
		r.analyzeClass(node, s)
		r.validateClassicTargets(node)
	case *syntax.TypeAlias:
		if !r.skipTypeChecks {
			local := s.child()
			local.declaredTypeParameters = node.TypeParameters
			r.reportUnknownTypes(node.TargetType, local)
		}
	case *syntax.Interface:
		r.recordImportTypes(s, node.ExtendsTypes...)
		r.checkInterfaceTypes(node, s)
	case *syntax.Namespace:
		r.analyzeNamespace(node, s)
	case *syntax.Enum:
		r.analyzeEnum(node, s)
	case *syntax.Variable:
		if len(node.Declarations) > 0 {
			for _, declarator := range node.Declarations {
				r.statement(declarator, s)
			}
			return
		}
		if node.ReceiverType != nil {
			r.analyzeExtensionProperty(node, s)
			return
		}
		typeScope := s.ambientDeclarationScope(node)
		unknownType := r.reportUnknownTypes(node.TypeAnnotation, typeScope)
		if node.Delegate != nil {
			r.expression(node.Delegate, s)
			r.Delegates[node] = r.delegateKind(node.Delegate)
			valueType := r.delegateValueType(node.Delegate, s)
			r.bindPattern(node.Name, node, s, "delegate", s.annotationType(node.TypeAnnotation, valueType))
			return
		}
		if !node.Declared && node.Initializer == nil {
			switch node.DeclarationKind {
			case "const", "val":
				r.addIssue(node.Name, "MYL2000", "'%s' declarations must be initialized", node.DeclarationKind)
			case "var":
				if identifier, ok := node.Name.(*syntax.Identifier); ok && node.TypeAnnotation == nil {
					r.addIssue(identifier, "MYL2000", "Variable '%s' implicitly has an 'any' type", identifier.Name)
				}
			}
		}
		var initializing []*Binding
		if node.Initializer != nil {
			for _, name := range syntax.BindingIdentifiers(node.Name) {
				binding := r.bind(s, name, node, node.DeclarationKind, s.annotationType(node.TypeAnnotation, "any"))
				r.initializing[binding] = s.functionDepth
				initializing = append(initializing, binding)
			}
		}
		inferred := r.variableInitializer(node.Initializer, node.TypeAnnotation, s)
		for _, binding := range initializing {
			delete(r.initializing, binding)
		}
		if !r.skipTypeChecks {
			r.checkPrimitiveDestructuring(node.Name, node.Initializer, inferred)
		}
		chosen := typeScope.annotationType(node.TypeAnnotation, inferred)
		if contextual := r.contextualClassInstance(node.Initializer, chosen, s); contextual != "" {
			inferred = contextual
		}
		if !r.skipTypeChecks && !unknownType && node.TypeAnnotation != nil && node.Initializer != nil {
			r.checkVariableInitializer(node, inferred, chosen, s)
		}
		r.bindPattern(node.Name, node, s, node.DeclarationKind, chosen)
		if name, ok := node.Name.(*syntax.Identifier); ok {
			if node.TypeAnnotation != nil {
				r.Bindings[name].member = typeMember{name: node.TypeAnnotation.Name, scope: typeScope}
			} else {
				binding := r.Bindings[name]
				binding.member = r.typeMembers[node.Initializer]
				if node.DeclarationKind == "const" || node.DeclarationKind == "val" {
					binding.constantLiteral = r.primitiveLiteral(node.Initializer, inferred)
				}
			}
		} else if binding, ok := node.Name.(*syntax.ObjectBinding); ok {
			member := r.inferenceType(node.Initializer, s)
			if node.TypeAnnotation != nil {
				member = typeMember{name: node.TypeAnnotation.Name, scope: s}
			}
			r.refineObjectBinding(binding, member)
		}
	case *syntax.Function:
		if node.Operator != "" && !r.skipTypeChecks {
			r.checkOperatorArity(node.Name, node.Operator, len(syntax.ValueParameters(node.Parameters)))
		}
		if node.ReceiverType != nil {
			s = r.extensionScope(node.ReceiverType.Name, s)
			r.bindImplicitExtensions(s, node.ReceiverType.Name, nil)
			s.declaredTypeParameters = node.TypeParameters
			if r.reportUnknownTypes(node.ReceiverType, s) {
				receiver := s.names["this"]
				receiver.unresolvedType, receiver.Type = true, "unknown"
			}
			if len(node.ReceiverTypeArguments) != 0 {
				arguments := make([]string, len(node.ReceiverTypeArguments))
				for i, argument := range node.ReceiverTypeArguments {
					arguments[i] = argument.Name
				}
				name := node.ReceiverType.Name + "<" + strings.Join(arguments, ", ") + ">"
				s.names["this"].member = typeMember{name: name, scope: s}
			}
		}
		local := r.parameterScope(node.Parameters, s, true, node.TypeParameters, node.ReturnType)
		local.hasArguments = true
		for _, parameter := range node.Parameters {
			if parameter.TypeAnnotation != nil {
				r.trackScope(parameter.TypeAnnotation, local)
			}
		}
		local.synchronous = node.Sync
		binding := r.Bindings[node.Name]
		if binding != nil && node.ReturnType == nil && !binding.overloaded && !node.Declared && !node.MissingBody {
			if node.Generator {
				local.returns.yield = &yieldInference{binding: binding, async: node.Async || node.Sync}
			} else {
				local.returns.inferred = &returnInference{}
			}
		}
		if node.ReceiverType == nil && r.canUseCallableSignature(node.Body, local.returns) {
			return
		}
		r.callableBody(node.Body, node.Name, node.ReturnType, local, node.Async || node.Sync, node.Generator, node.Declared || node.MissingBody)
		if inference := local.returns.inferred; inference != nil {
			binding.Type = inference.result(node.Async || node.Sync)
		}
		if inference := local.returns.yield; inference != nil {
			inference.update()
			r.generators = append(r.generators, inference)
		}
	case *syntax.Block:
		local := s.child()
		r.trackScope(node, local)
		r.statements(node.Body, local)
	case *syntax.Expression:
		returned := node.Kind == syntax.ReturnStatement
		if returned {
			r.checkReturnContext(node, s)
		}
		actual := r.expressionWithAwait(node.Expression, s, returned)
		if returned {
			r.checkReturn(node, actual, s.returns)
		} else if call, ok := node.Expression.(*syntax.Call); ok && node.Kind == syntax.ExpressionStatement {
			r.narrowAssertionCall(call, s)
		} else if binary, ok := node.Expression.(*syntax.Binary); ok {
			if binary.Operator == "=" {
				r.narrowAfterInitialization(binary, s, typeMember{})
			} else if binary.Operator == "??=" {
				left := assertedNonNullType(r.Types[binary.Left])
				r.narrowAfterInitialization(binary, s, typeMember{name: left, scope: s})
			} else if r.Types[binary.Right] == "never" {
				r.narrowAfterLogicalGuard(binary, s)
			}
		}
	case *syntax.If:
		r.expression(node.Condition, s)
		r.statement(node.ThenBranch, r.conditionScope(node.Condition, s, true))
		r.statement(node.ElseBranch, r.conditionScope(node.Condition, s, false))
		thenExits, elseExits := r.statementStopsFlow(node.ThenBranch), r.statementStopsFlow(node.ElseBranch)
		if thenExits != elseExits {
			r.narrowCondition(node.Condition, s, elseExits)
		} else if node.ElseBranch == nil {
			r.narrowAfterGuardInitialization(node, s)
		}
	case *syntax.While:
		r.expression(node.Condition, s)
		body := r.conditionScope(node.Condition, s, true)
		body.control.inLoop = true
		r.statement(node.Body, body)
	case *syntax.With:
		r.expression(node.Object, s)
		r.statement(node.Body, s.child())
	case *syntax.DoWhile:
		inLoop := s.control.inLoop
		s.control.inLoop = true
		r.statement(node.Body, s)
		s.control.inLoop = inLoop
		r.expression(node.Condition, s)
	case *syntax.Switch:
		r.expression(node.Discriminant, s)
		issueStart := len(r.Issues)
		local := s.child()
		local.control.inSwitch = true
		for i, clause := range node.Cases {
			r.expression(clause.Test, local)
			body := local
			if i == 0 || r.statementsExit(node.Cases[i-1].Consequent, true) {
				body = r.switchClauseScope(node.Discriminant, clause, node.Cases, local)
			}
			r.statements(clause.Consequent, body)
		}
		bodyIssuesEnd := len(r.Issues)
		r.checkSwitchCases(node)
		// Switch diagnostics precede the case body diagnostics.
		if switchIssues := slices.Clone(r.Issues[bodyIssuesEnd:]); len(switchIssues) > 0 {
			r.Issues = slices.Insert(r.Issues[:bodyIssuesEnd], issueStart, switchIssues...)
		}
	case *syntax.ForEach:
		local, async := r.iterationScope(node.Iterator, node.Iterable, s, node.IterationKind)
		local.control.inLoop = true
		if async || node.IsAwait {
			r.AsyncForStatements[node] = true
		}
		r.statement(node.Body, local)
	case *syntax.ForLoop:
		local := s.child()
		if _, isVariable := node.Initializer.(*syntax.Variable); isVariable {
			r.statement(node.Initializer, local)
		} else {
			r.expression(node.Initializer, local)
		}
		r.expression(node.Condition, local)
		body := r.conditionScope(node.Condition, local, true)
		body.control.inLoop = true
		r.expression(node.Update, body)
		r.statement(node.Body, body)
	case *syntax.Try:
		r.statement(node.TryBlock, s)
		if node.CatchClause != nil {
			local := s.child()
			if parameter := node.CatchClause.Parameter; parameter != nil {
				if annotation := node.CatchClause.TypeAnnotation; annotation != nil && annotation.Name != "any" && annotation.Name != "unknown" {
					r.addIssue(annotation, "MYL2000", "Catch parameter type must be 'any' or 'unknown'")
				}
				r.bindPattern(parameter, node.CatchClause, local, "parameter", typeName(node.CatchClause.TypeAnnotation, "any"))
			}
			r.statement(node.CatchClause.Body, local)
		}
		if node.FinallyBlock != nil {
			r.statement(node.FinallyBlock, s)
		}
		if r.tryWritesReachContinuation(node) {
			r.narrowAfterInitializations(node.TryBlock.Body, s, nil)
		}
	}
}

func (r *Result) bindPattern(node, declaration syntax.Node, s *scope, kind, valueType string) {
	switch n := node.(type) {
	case *syntax.Identifier:
		r.bind(s, n, declaration, kind, valueType)
	case *syntax.ArrayBinding:
		tuple, tupleType := tupleElements(valueType)
		elementType, _, homogeneous := arrayType(valueType)
		for index, element := range n.Elements {
			item, rest := element.(*syntax.BindingItem)
			rest = rest && item.Rest
			current := "any"
			if homogeneous {
				current = elementType
				if rest {
					current = valueType
				}
			} else if tupleType && index < len(tuple) {
				current = tuple[index]
				if rest {
					current = "[" + strings.Join(tuple[index:], ", ") + "]"
				}
			}
			r.bindPattern(element, declaration, s, kind, current)
		}
	case *syntax.ObjectBinding:
		for _, element := range n.Elements {
			r.bindPattern(element, declaration, s, kind, "any")
		}
	case *syntax.BindingItem:
		if n.Computed {
			r.expression(n.PropertyName, s)
		}
		r.expression(n.Initializer, s)
		r.bindPattern(n.Name, declaration, s, kind, s.annotationType(n.TypeAnnotation, valueType))
	}
}

func (r *Result) refineObjectBinding(binding *syntax.ObjectBinding, member typeMember) {
	if member.scope == nil {
		return
	}
	seen := make(map[aliasReference]bool)
	for _, element := range binding.Elements {
		item, ok := element.(*syntax.BindingItem)
		if !ok || item.Rest || item.TypeAnnotation != nil || item.Initializer != nil {
			continue
		}
		key := item.PropertyName
		if key == nil {
			key = item.Name
		}
		property := objectPropertyName(key)
		if item.Computed {
			property = computedObjectKey(key, member.scope)
		}
		property = propertyKey(property)
		if property == "" {
			continue
		}
		field, found := member.at(strconv.Quote(property), seen)
		if !found {
			continue
		}
		switch name := item.Name.(type) {
		case *syntax.Identifier:
			symbol := r.Bindings[name]
			symbol.Type = field.resolvedName(seen)
			symbol.member = field
		case *syntax.ObjectBinding:
			r.refineObjectBinding(name, field)
		}
	}
}

func (r *Result) parameterScope(parameters []*syntax.Parameter, parent *scope, requireAnnotation bool, types []*syntax.TypeParameter, result *syntax.Identifier) *scope {
	local := parent.child()
	local.functionDepth++
	local.synchronous = false
	local.returns = returnContract{}
	local.control = controlFlowContext{}
	local.declaredTypeParameters = types
	var unresolved map[*syntax.Parameter]bool
	if !r.skipTypeChecks {
		r.reportUnknownTypes(result, local)
		for _, parameter := range parameters {
			if parameter.ThisParameter {
				continue
			}
			if _, object := parameter.Name.(*syntax.ObjectBinding); object {
				syntax.WalkNodes(parameter.Name, func(node syntax.Node) bool {
					if item, ok := node.(*syntax.BindingItem); ok {
						r.reportUnknownTypes(item.TypeAnnotation, local)
						return true
					}
					_, object := node.(*syntax.ObjectBinding)
					return object
				}, nil)
			}
			if r.reportUnknownTypes(parameter.TypeAnnotation, local) {
				if unresolved == nil {
					unresolved = make(map[*syntax.Parameter]bool)
				}
				unresolved[parameter] = true
			}
		}
	}
	for _, parameter := range parameters {
		if !r.skipTypeChecks && requireAnnotation && !r.program.TypeScript && parameter.TypeAnnotation == nil && parameter.DefaultValue == nil {
			if identifier, ok := parameter.Name.(*syntax.Identifier); ok && !parameter.ThisParameter {
				r.addIssue(identifier, "MYL2023", "Parameter '%s' must declare an explicit type annotation", identifier.Name)
			}
		}
		valueType := r.expression(parameter.DefaultValue, local)
		parameterType := local.annotationType(parameter.TypeAnnotation, valueType)
		if !r.skipTypeChecks && parameter.Rest && parameter.TypeAnnotation != nil &&
			(primitiveType(parameterType) != "" && parameterType != "unknown" || parameter.TypeAnnotation.Name == "any") {
			if identifier, ok := parameter.Name.(*syntax.Identifier); ok {
				r.addIssue(parameter.TypeAnnotation, "MYL2000", "Rest parameter '%s' must have an array type", identifier.Name)
			}
		}
		if unresolved[parameter] {
			parameterType = "unknown"
		}
		r.bindPattern(parameter.Name, parameter, local, "parameter", parameterType)
		if unresolved[parameter] {
			for _, name := range syntax.BindingIdentifiers(parameter.Name) {
				r.Bindings[name].unresolvedType = true
			}
		} else if parameter.TypeAnnotation != nil {
			member := typeMember{name: parameter.TypeAnnotation.Name, scope: local}
			switch binding := parameter.Name.(type) {
			case *syntax.Identifier:
				r.Bindings[binding].member = member
			case *syntax.ObjectBinding:
				r.refineObjectBinding(binding, member)
			}
		}
	}
	return local
}

func (r *Result) addIssue(node syntax.Node, code, format string, args ...any) {
	if r.skipTypeChecks {
		return
	}
	r.Issues = append(r.Issues, Issue{Code: code, Message: fmt.Sprintf(format, args...), Range: node.Location()})
}

func numeric(t string) bool { return t == "int" || t == "number" }

func assignable(from, to string) bool {
	if required, optional := strings.CutSuffix(to, "?"); optional && from != to {
		return from == "undefined" || assignable(from, required)
	}
	if fromElement, fromReadOnly, fromArray := arrayType(from); fromArray {
		if toElement, toReadOnly, toArray := arrayType(to); toArray {
			return (!fromReadOnly || toReadOnly) && assignable(fromElement, toElement)
		}
	}
	return from == "any" || to == "any" || to == "unknown" || from == to ||
		from == "int" && to == "number" || from == "long" && to == "bigint" || from == "object" && strings.HasPrefix(to, "{") ||
		to == "object" && strings.HasPrefix(from, "{") || to == "boolean" && (from == "true" || from == "false")
}

func literalType(node *syntax.Literal) string {
	switch node.Kind {
	case syntax.IntLiteral:
		if node.ExplicitInt {
			return "int"
		}
		return "number"
	case syntax.FloatLiteral:
		return "number"
	case syntax.StringLiteral:
		return "string"
	case syntax.BooleanLiteral:
		return "boolean"
	case syntax.CharacterLiteral:
		return "int"
	case syntax.BigIntLiteral:
		return "bigint"
	case syntax.LongLiteral:
		return "long"
	default:
		return "any"
	}
}

func binaryType(node *syntax.Binary, left, right string) string {
	switch node.Operator {
	case "<", ">", "<=", ">=", "==", "!=", "===", "!==", "in", "is", "instanceof":
		return "boolean"
	case "<=>", "<<", ">>", ">>>", "&", "|", "^", "\\":
		return "int"
	case "+":
		if left == "string" || right == "string" {
			return "string"
		}
	case "??":
		switch left {
		case "unknown", "null", "undefined", "void":
			return right
		}
		if !nullishUnion(left) {
			return left
		}
		retained := assertedNonNullType(left)
		if retained == "never" {
			return right
		}
		if right == "never" || assignable(right, retained) {
			return retained
		}
		if assignable(retained, right) {
			return right
		}
		return optionalTypeLabel(joinedTypeUnion([]string{retained, right}))
	case "||", "&&":
		if right == "never" {
			if node.Operator != "&&" {
				var retained []string
				for _, member := range splitTypeList(strings.TrimSuffix(left, "?"), '|') {
					if member != "null" && member != "undefined" {
						retained = append(retained, member)
					}
				}
				if len(retained) == 0 {
					return "never"
				}
				return strings.Join(retained, " | ")
			}
			return left
		}
	}
	if left == right {
		return left
	}
	if numeric(left) && numeric(right) {
		return "number"
	}
	return "any"
}

func (r *Result) expression(node syntax.Node, s *scope) string {
	return r.expressionWithAwait(node, s, false)
}

func (r *Result) expressionWithAwait(node syntax.Node, s *scope, preservePromise bool) string {
	return r.expressionInContext(node, s, preservePromise, typeMember{})
}

func (r *Result) expressionInContext(node syntax.Node, s *scope, preservePromise bool, expected typeMember) string {
	return r.visitExpression(node, s, preservePromise, expected, false)
}

// Copy the original literal across immutable aliases once at declaration time.
// Uses in a different scope must never resolve an initializer by its spelling.
func (r *Result) primitiveLiteral(node syntax.Node, inferred string) syntax.Node {
	switch value := node.(type) {
	case *syntax.Identifier:
		if source := r.Bindings[value]; source != nil {
			return source.constantLiteral
		}
	case *syntax.Literal:
		if inferred == "string" || inferred == "number" || inferred == "boolean" {
			return value
		}
	case *syntax.Unary:
		if _, ok := value.Argument.(*syntax.Literal); ok && inferred == "number" && (value.Operator == "-" || value.Operator == "+") {
			return value
		}
	}
	return nil
}

func (r *Result) literalSource(expression syntax.Node) syntax.Node {
	if id, ok := expression.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.constantLiteral != nil {
			return binding.constantLiteral
		}
	}
	return expression
}

func contextualLiteralType(expected typeMember, node syntax.Node, fallback string) string {
	target := expected.comparisonType().name
	if target == fallback {
		return fallback
	}
	literal := argumentLiteralName(node, fallback)
	if target == literal || strings.ContainsRune(target, '|') && slices.Contains(splitTypeList(target, '|'), literal) {
		return literal
	}
	return fallback
}

// A method binding stores its result for direct calls. Reading the same
// member as a value needs its whole signature, including parameter types.
func (r *Result) visitExpression(node syntax.Node, s *scope, preservePromise bool, expected typeMember, callee bool) string {
	valueType := "any"
	switch node := node.(type) {
	case nil:
		return valueType
	case *syntax.Literal:
		valueType = literalType(node)
		if expected.scope != nil {
			valueType = contextualLiteralType(expected, node, valueType)
		}
	case syntax.Base:
		switch node.Kind {
		case syntax.NullLiteral:
			valueType = "null"
		case syntax.UndefinedLiteral:
			valueType = "undefined"
		case syntax.MissingExpression:
			r.addIssue(node, "MYL2000", "Expected an expression")
			valueType = "unknown"
		}
	case *syntax.ReceiverLabel:
		if binding := s.lookup("this@" + node.Label); binding != nil {
			valueType = binding.Type
			r.ReceiverLabels[node] = r.ReceiverBindings[binding]
		} else {
			r.addIssue(node, "MYL2001", "Undefined receiver label '%s'", node.Label)
		}
	case *syntax.Identifier:
		binding := s.lookup(node.Name)
		if binding == nil && node.Name == "arguments" && s.hasArguments {
			valueType = "IArguments"
			break
		}
		depth, initializing := r.initializing[binding]
		checkedVar := binding != nil && binding.Kind == "var" && !r.program.TypeScript
		if binding != nil && (!initializing || s.functionDepth > depth || checkedVar) {
			r.Bindings[node] = binding
			if binding.member.scope != nil {
				r.typeMembers[node] = binding.member
			}
			if binding.Kind != "function" {
				valueType = s.bindingType(binding)
				if expected.scope != nil && binding.constantLiteral != nil {
					valueType = contextualLiteralType(expected, binding.constantLiteral, valueType)
				}
				if narrowed := s.narrowedType(flowReference{binding: binding}); narrowed.scope != nil {
					r.typeMembers[node] = narrowed
				} else if valueType != binding.Type && binding.member.scope != nil {
					member := binding.member
					member.name = valueType
					r.typeMembers[node] = member
				}
			}
			if (binding.Kind == "function" || binding.Kind == "method" && !callee) && binding.declaredIn != nil && r.typeMembers[node].scope == nil {
				if member := functionDeclarationType(binding); member.scope != nil {
					r.typeMembers[node] = member
					if binding.Kind == "method" {
						valueType = member.name
					}
				}
			}
			if binding.Kind == "enumMember" {
				r.EnumReferences[node] = binding.Declaration.(*syntax.Enum).Name.Name
			}
			if binding.Kind == "field" && binding.declaredIn != nil && r.typeMembers[node].scope == nil {
				r.typeMembers[node] = typeMember{name: valueType, scope: binding.declaredIn}
			}
			if binding.Kind == "field" || binding.Kind == "method" {
				receiver := r.staticOwners[binding]
				if receiver == "" {
					receiver = "this"
				}
				r.ReceiverNames[node] = receiver
			}
		} else {
			r.addIssue(node, "MYL2001", "Undefined variable '%s'", node.Name)
		}
	case *syntax.Class:
		r.checkNodeAnnotations(node, s)
		class := *node
		// The expression owns its type and self binding. Two class expressions
		// may share a name without introducing that name in the outer scope.
		local := s.child()
		if class.Name == nil {
			class.Name = &syntax.Identifier{Base: syntax.Base{Kind: syntax.IdentifierKind, Range: node.Range}, Name: "__anonymous"}
		} else {
			r.bind(local, class.Name, &class, "class", class.Name.Name)
		}
		*local.declareClassType(&class) = r.collectClassMembers(&class, local)
		r.analyzeClass(&class, local)
		r.validateClassicTargets(node)
		valueType = "typeof " + class.Name.Name
		r.typeMembers[node] = typeMember{name: valueType, scope: local}
	case *syntax.FunctionValue:
		r.functionValueBody(node, s, callableContextFor(expected))
	case *syntax.Arrow:
		context := callableContextFor(expected)
		if node.ContextualObjectLiteral != nil && !context.callable {
			valueType = r.expressionInContext(node.ContextualObjectLiteral, s, false, expected)
			r.typeMembers[node] = r.typeMembers[node.ContextualObjectLiteral]
		} else if context.receiver == "" {
			r.arrowBody(node, s, context)
		} else {
			r.receiverLambda(node, context.receiver, "lambda", len(context.parameters) != 0, s, context)
			r.typeMembers[node] = expected
		}
	case *syntax.Binary:
		if r.scopedBindings != nil {
			switch node.Operator {
			case "=", "==", "!=", "===", "!==":
				r.LiteralContexts = append(r.LiteralContexts, node)
			}
		}
		assignment := node.Kind == syntax.AssignmentExpression
		if assignment && node.Operator == "=" && isDestructuringTarget(node.Left) {
			valueType = r.expressionInContext(node.Right, s, false, expected)
			source := r.inferenceType(node.Right, s)
			r.destructuringWrite(node.Left, source, s)
			r.typeMembers[node] = source
			break
		}
		if assignment && !isAssignmentTarget(node.Left) {
			r.addIssue(node.Left, "MYL2000", "Invalid assignment target: left side must be an identifier or member access")
		}
		priorWriteTarget := r.pureWriteTarget
		if assignment && node.Operator == "=" {
			r.pureWriteTarget = node.Left
		}
		left := r.expression(node.Left, s)
		r.pureWriteTarget = priorWriteTarget
		readonlyTarget := assignment && !r.skipTypeChecks && r.checkReadonlyWrite(node.Left, s)
		rightScope := s
		if node.Operator == "&&" || node.Operator == "||" {
			rightScope = r.conditionScope(node.Left, s, node.Operator == "&&")
		} else if node.Operator == "??" {
			rightScope = s.child()
			r.narrowReference(node.Left, rightScope, func(member string) bool { return !keepsNonNullish(member) })
		}
		var target typeMember
		if assignment && node.Operator == "=" {
			target = r.expressionType(node.Left, s)
		}
		right := r.expressionInContext(node.Right, rightScope, false, target)
		missingSetter := false
		if member, ok := node.Left.(*syntax.Member); ok && member.Computed && !member.Optional && node.Operator == "=" {
			receiver := r.TextualType(member.Object)
			if setter, found := r.lookupExtension(receiver, "operator[]=", right); found {
				r.IndexWrites[node] = setter
			} else {
				missingSetter = r.indexOperatorMismatch(member, receiver, "[]=", right)
			}
		}
		if assignment && !r.skipTypeChecks && !missingSetter && r.IndexWrites[node].Name == "" {
			if readonlyTarget {
				if r.scopedBindings != nil {
					r.checkImportedReadonlyWriteType(node, right, s)
				}
			} else {
				r.checkAssignmentType(node, right, s)
			}
		}
		if operator, ok := r.operator(node, left, right); ok {
			r.OperatorCalls[node] = operator
			valueType = operator.Type
			if operator.Negate || operator.Comparison != "" {
				valueType = "boolean"
			}
		} else {
			valueType = binaryType(node, left, right)
			if node.Operator == "??" {
				if _, literal := node.Right.(*syntax.Literal); literal && dependsOnLiteral(left) {
					valueType = binaryType(node, left, argumentLiteralName(node.Right, right))
				}
				if member := r.expressionType(node.Left, s); member.scope != nil && valueType == assertedNonNullType(left) {
					member.name = assertedNonNullType(member.name)
					r.typeMembers[node] = member
				} else if member := r.expressionType(node.Right, rightScope); member.scope != nil && valueType == right {
					r.typeMembers[node] = member
				}
			}
			if assignment && node.Operator == "=" && syntax.IsOptionalChain(node.Left) && nullishUnion(left) {
				valueType = optionalTypeLabel(joinedTypeUnion([]string{right, "undefined"}))
			}
			if r.checkArithmetic(node, left, right, s) && valueType != "any" {
				valueType = "unknown"
			}
			r.checkOrderingComparison(node, left, right, s)
		}
		r.recordIntegerDivisionWarning(node, valueType)
	case *syntax.Update:
		if !isAssignmentTarget(node.Argument) || syntax.IsOptionalChain(node.Argument) {
			r.addIssue(node.Argument, "MYL2000", "The left-hand side of an increment/decrement operator must be a variable or property access")
		}
		valueType = r.expression(node.Argument, s)
		if !r.skipTypeChecks && !r.checkReadonlyWrite(node.Argument, s) {
			operand := valueType
			if syntax.IsOptionalChain(node.Argument) && primitiveType(operand) != "" {
				operand += " | undefined"
			}
			if r.invalidUpdateType(operand, s) {
				r.addIssue(node.Argument, "MYL2021", "Operator '%s' cannot be applied to type '%s'", node.Operator, optionalTypeLabel(operand))
			}
		}
	case *syntax.Unary:
		valueType = r.expressionWithAwait(node.Argument, s, node.Operator == "await" || node.Operator == "go")
		switch node.Operator {
		case "yield", "yield*":
			if !s.control.generator {
				r.addIssue(node, "MYL2016", "The 'yield' keyword is only allowed inside generator functions")
				valueType = "any"
			} else {
				r.observeYield(node, valueType, s)
			}
		case "+", "-":
			valueType = r.unaryOperator(node, valueType, s)
			if expected.scope != nil && valueType == "number" {
				valueType = contextualLiteralType(expected, node, valueType)
			}
		case "!":
			valueType = "boolean"
		case "~":
			valueType = "int"
		case "typeof":
			valueType = "string"
		case "void":
			valueType = "undefined"
		case "await":
			if s.functionDepth > 0 && !s.control.async && !r.skipTypeChecks {
				r.addIssue(node, "MYL2000", "The 'await' keyword is only allowed inside async or sync functions or at the top level")
				valueType = "unknown"
				break
			}
			valueType = awaitedUtilityType(valueType)
			if member := r.typeMembers[node.Argument]; member.scope != nil {
				member.name = awaitedUtilityType(member.name)
				r.typeMembers[node] = member
			}
		case "go":
			preservePromise = true
			if !s.synchronous && !r.skipTypeChecks {
				start, end := node.Range.Start, node.Range.Start
				end.Offset += len(node.Operator)
				end.Column += len(node.Operator)
				r.Issues = append(r.Issues, Issue{
					Code: "MYL2000", Message: "The 'go' operator is only allowed inside sync functions",
					Range: lexer.Range{Start: start, End: end},
				})
			}
		}
	case *syntax.Chain:
		valueType = r.expression(node.Receiver, s)
		for _, operation := range node.Operations {
			r.expression(operation, s)
		}
	case *syntax.NamedArgument:
		valueType = r.expressionInContext(node.Value, s, false, expected)
	case *syntax.Call:
		valueType = r.call(node, s, expected)
		if syntax.IsOptionalChain(node) {
			valueType = r.optionalExpressionType(node, valueType)
		}
	case *syntax.New:
		valueType = r.expression(node.Callee, s)
		r.checkAbstractConstruction(node.Callee)
		for _, arg := range node.Args {
			r.expression(arg, s)
		}
		r.validateClassConstruction(node.Callee, node.Args, node.TypeArguments, s, node.Callee)
		if known, promise := r.standardPromiseConstruction(node.Callee, node.Args, node.TypeArguments, s); promise {
			valueType = known
		} else if callee, ok := node.Callee.(*syntax.Identifier); ok {
			valueType = r.runtimeConstructorType(r.Bindings[callee], node.TypeArguments, node.Args, valueType, s)
		}
		if reference, query := strings.CutPrefix(valueType, "typeof "); query {
			constructorScope := r.expressionScope(node.Callee, s)
			if class, origin := constructorScope.classType(reference); class != nil {
				if parameters, known := classConstructorParameters(class); known && !r.skipTypeChecks {
					r.validateCallArguments(node.Args, node.Callee, parameters, origin, s)
				}
				valueType = reference
				r.typeMembers[node] = typeMember{name: reference, scope: constructorScope}
			}
		}
		if strings.HasPrefix(valueType, "{") {
			constructor := r.expressionType(node.Callee, s).comparisonType()
			if signature, found := constructor.at("new", make(map[aliasReference]bool)); found {
				if callable, known := callableValueSignature(signature); known && callable.returnType != nil {
					if !r.skipTypeChecks {
						r.validateCallArguments(node.Args, node.Callee, callable.parameters, signature.scope, s)
					}
					result := typeMember{name: callable.returnType.Name, scope: signature.scope}
					valueType = result.resolvedName(make(map[aliasReference]bool))
					r.typeMembers[node] = result
				}
			}
		}
		valueType = r.rememberClassInstance(node, node.Callee, node.Args, node.TypeArguments, s, expected, valueType)
	case *syntax.PropertyReference:
		owner := r.expression(node.Object, s)
		target := "any"
		if member := r.member(owner, node.Property.Name); member != nil {
			target = member.Type
			r.Bindings[node.Property] = member
		}
		valueType = "Property<" + target + ">"
	case *syntax.Member:
		if node.ImportMetadata() {
			valueType = "ImportMeta"
			break
		}
		keepReceiver := false
		if name, ok := node.Property.(*syntax.Identifier); ok && !node.Computed {
			keepReceiver = name.Name == "then" || name.Name == "catch" || name.Name == "finally"
		}
		of := r.expressionWithAwait(node.Object, s, keepReceiver)
		r.checkNullableMemberAccess(node, of)
		if node.NonNullAsserted {
			of = strings.TrimSuffix(of, "?")
		}
		if node.Computed {
			r.expression(node.Property, s)
			receiver := r.TextualType(node.Object)
			if getter, ok := r.lookupExtension(receiver, "operator[]", r.Types[node.Indices()[0]]); ok && !node.Optional {
				r.IndexReads[node] = getter
				valueType = getter.Type
			} else {
				if node != r.pureWriteTarget {
					r.indexOperatorMismatch(node, receiver, "[]", "")
				}
				if element, _, array := arrayType(of); array {
					valueType = element
					if receiver := r.typeMembers[node.Object]; receiver.scope != nil {
						if member, found := receiver.at("number", make(map[aliasReference]bool)); found {
							r.typeMembers[node] = member
							valueType = member.resolvedName(make(map[aliasReference]bool))
						}
					}
				} else if primitiveType(of) == "string" && (r.Types[node.Property] == "int" || r.Types[node.Property] == "number") {
					valueType = "string"
				} else if name := writePropertyName(node); name != "" {
					if binding := r.member(of, name); binding != nil {
						valueType = binding.Type
					} else if member, found := r.expressionMember(node.Object, name, s, syntax.IsOptionalChain(node)); found {
						valueType = member.resolvedName(make(map[aliasReference]bool))
						r.typeMembers[node] = member
					}
				} else if of == "unknown" {
					valueType = "unknown"
				}
			}
		} else if name, ok := node.Property.(*syntax.Identifier); ok {
			var extension Extension
			var imported bool
			extensionType := extensionTargetType(node, of)
			if len(r.ImportedExtensions) != 0 {
				extension, imported = r.findExtension(extensionType, name.Name, "any", true)
			}
			if !imported {
				r.checkClassMemberAccess(node, name, of, s)
			}
			if owner, ok := node.Object.(*syntax.Identifier); ok && name.Name == "prototype" {
				if binding := r.Bindings[owner]; binding != nil && binding.Kind == "class" {
					valueType = of
					break
				}
			}
			propertyType, property := strings.CutPrefix(of, "Property<")
			if imported {
				valueType = r.resolveExtensionMember(node, extension, s)
			} else if property && name.Name == "value" {
				valueType = strings.TrimSuffix(propertyType, ">")
			} else if property && name.Name == "name" {
				valueType = "string"
			} else if member := r.member(of, name.Name); member != nil {
				r.Bindings[name] = member
				if setterOnly(member) && node != r.pureWriteTarget {
					r.addIssue(name, "MYL2000", "Property '%s' on type '%s' has no getter", name.Name, of)
				}
				valueType = member.Type
				if !callee && member.Kind == "method" && member.declaredIn != nil {
					if callable := functionDeclarationType(member); callable.scope != nil {
						r.typeMembers[node] = callable
						valueType = callable.name
					}
				}
				if member.Kind == "field" && member.declaredIn != nil {
					field := typeMember{name: valueType, scope: member.declaredIn}
					if class := member.methodOwner; class != nil && len(class.TypeParameters) > 0 {
						receiver := r.expressionType(node.Object, s)
						seen := make(map[aliasReference]bool)
						if projected, ok := receiver.projectClassMember(member.Declaration, class, member.declaredIn, seen); ok {
							field = projected
							valueType = field.resolvedName(seen)
						}
					}
					r.typeMembers[node] = field
				}
			} else if member, known := r.importedNamespaceValue(node, s); known {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, known := r.namespaceValue(node.Object, name); known {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, found := r.expressionMember(node.Object, name.Name, s, syntax.IsOptionalChain(node) || node.NonNullAsserted || nullishUnion(of)); found {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, found := r.declaredRuntimeMember(node.Object, name.Name, s); found {
				valueType = member.name
				r.typeMembers[node] = member
			} else if extension, ok := r.memberExtension(node, extensionType, name.Name, s); ok {
				if extension.Getter || extension.imported {
					valueType = r.resolveExtensionMember(node, extension, s)
				}
			} else if enumType := r.enumMemberType(of, name, node, s); enumType != "" {
				valueType = enumType
			} else if r.checkMissingMember(node, name, of, s) {
				valueType = "unknown"
			}
		}
		if node.Optional || syntax.IsOptionalChain(node) && nullishUnion(of) {
			valueType = r.optionalExpressionType(node, valueType)
		}
		if narrowed := s.narrowedType(r.flowReference(node)); narrowed.name != "" && node != r.pureWriteTarget {
			valueType = narrowed.name
			if narrowed.scope != nil {
				r.typeMembers[node] = narrowed
			} else if member := r.typeMembers[node]; member.scope != nil {
				member.name = narrowed.name
				r.typeMembers[node] = member
			}
		}
	case *syntax.Is:
		r.expression(node.Left, s)
		if node.Right.Kind == syntax.PatternType {
			name := node.Right.Type
			if binding := s.lookup(name.Name); binding != nil && binding.Kind == "class" {
				r.Bindings[name] = binding
			}
		}
		r.bindMatchPattern(node.Right, s.child())
		switch node.Right.Kind {
		case syntax.PatternType:
			if syntax.PrimitiveMatcher(node.Right.Type.Name) == "" {
				if binding := r.Bindings[node.Right.Type]; binding == nil || binding.Kind != "class" {
					r.addIssue(node.Right.Type, "MYL2000", "The right side of 'is' must be a class name or built-in matcher pattern")
				}
			}
		case syntax.PatternExpression:
			r.addIssue(node.Right.Operand, "MYL2000", "The right side of 'is' must be a class name or built-in matcher pattern")
		}
		valueType = "boolean"
	case *syntax.Match:
		r.expression(node.Subject, s)
		remaining := s.child()
		for index, arm := range node.Arms {
			r.expression(arm.Condition, remaining)
			local := r.conditionScope(arm.Condition, remaining, true)
			r.bindMatchPattern(arm.Pattern, local)
			r.narrowMatchPattern(node.Subject, arm.Pattern, local, true)
			r.trackScope(arm.Body, local)
			armType := r.expression(arm.Body, local)
			if block, ok := arm.Body.(*syntax.Block); ok {
				armType = r.valueBranch(block, local)
			}
			if index == 0 || valueType == "never" {
				valueType = armType
			} else if armType != "never" && valueType != armType {
				valueType = "any"
			}
			r.narrowCondition(arm.Condition, remaining, false)
			r.narrowMatchPattern(node.Subject, arm.Pattern, remaining, false)
		}
	case *syntax.JSX:
		if r.scopedBindings != nil {
			r.JSXElements = append(r.JSXElements, node)
		}
		if node.Reference != nil {
			r.expression(node.Reference, s)
		}
		r.checkJSXAttributes(node, s)
		for _, child := range node.Children {
			r.expression(child, s)
		}
		if r.scopedBindings != nil {
			valueType = "JSX.Element"
		}
	case *syntax.Fragment:
		for _, child := range node.Children {
			r.expression(child, s)
		}
	case *syntax.JSXContainer:
		r.expression(node.Expression, s)
	case *syntax.JSXAttribute:
		r.expression(node.Value, s)
	case *syntax.Object:
		if r.objectTypes != nil && expected.scope != nil {
			r.objectTypes[node] = expected
		}
		for _, property := range node.Properties {
			var field typeMember
			if entry, ok := property.(*syntax.ObjectEntry); ok && !entry.Computed && expected.scope != nil {
				if name := objectPropertyName(entry.Key); name != "" {
					field, _ = expected.at(name, make(map[aliasReference]bool))
				}
			}
			r.expressionInContext(property, s, false, field)
		}
		valueType = "object"
		if shape := r.inferenceType(node, s); shape.scope != nil {
			r.typeMembers[node] = shape
		}
	case *syntax.ObjectEntry:
		if node.Accessor != "" {
			name := objectPropertyName(node.Key)
			if node.Computed {
				name = computedObjectKey(node.Key, s)
				if name == "" {
					name = "[computed]"
				}
			}
			r.checkAccessorArity(node.Accessor, propertyKey(name), node.Key, node.Value.(*syntax.FunctionValue).Parameters)
		}
		if r.objectValueTypes != nil && expected.scope != nil {
			r.objectValueTypes[node] = expected
		}
		if node.Computed {
			r.expression(node.Key, s)
		}
		valueType = r.expressionInContext(node.Value, s, false, expected)
	case *syntax.ObjectSpread:
		valueType = r.expression(node.Argument, s)
		if slices.ContainsFunc(splitTypeList(valueType, '|'), func(alternative string) bool {
			switch primitiveType(alternative) {
			case "int", "number", "boolean", "bigint", "long", "string":
				return true
			default:
				return false
			}
		}) {
			r.addIssue(node, "MYL2000", "Spread types may only be created from object types; got '%s'", valueType)
		}
	case *syntax.Assertion:
		if node.Kind == syntax.SatisfiesExpression {
			target := typeMember{name: typeName(node.TypeAnnotation, "unknown"), scope: s}
			valueType = r.expressionInContext(node.Expression, s, false, target)
			source := r.inferenceType(node.Expression, s)
			r.typeMembers[node] = source
			if !r.skipTypeChecks && !r.recordValueAssignable(source, target, nil) {
				from, to := structuralAssignmentDiagnostic(source), structuralAssignmentDiagnostic(target.comparisonType())
				if shape, mapped := target.scope.mappedShape(target.name, make(map[aliasReference]bool)); mapped {
					for index, field := range shape.fields {
						if field.readonly {
							shape.fields[index].name = "readonly " + field.name
						}
					}
					to = shape.render(func(field typeMember) string { return field.resolvedName(make(map[aliasReference]bool)) })
				}
				if to == "object" && target.name != "object" {
					to = target.name
				}
				r.addIssue(node.TypeAnnotation, "MYL2000", "Type '%s' does not satisfy target type '%s'", from, to)
				r.nestedTypeMismatch(node.Expression, from, to)
			}
			break
		}
		valueType = r.expression(node.Expression, s)
		asserted := s.annotationType(node.TypeAnnotation, valueType)
		if asserted == "const" {
			r.typeMembers[node] = r.inferConstType(node.Expression, s)
		} else {
			if !r.skipTypeChecks && valueType != "any" {
				from := r.expressionType(node.Expression, s).comparisonType()
				to := (typeMember{name: typeName(node.TypeAnnotation, valueType), scope: s}).comparisonType()
				if !r.assertionTypesOverlap(node.Expression, from, to) {
					r.addIssue(node.TypeAnnotation, "MYL2000", "Type assertion from '%s' to '%s' may be unsafe because neither type is assignable to the other",
						assertionLabel(from, valueType), assertionLabel(to, asserted))
				}
			}
			valueType = asserted
		}
	case *syntax.NonNull:
		valueType = assertedNonNullType(r.expression(node.Expression, s))
		if member := r.typeMembers[node.Expression]; member.scope != nil {
			member.name = assertedNonNullType(member.name)
			r.typeMembers[node] = member
		}
	case *syntax.Conditional:
		r.expression(node.Test, s)
		thenScope := r.conditionScope(node.Test, s, true)
		elseScope := r.conditionScope(node.Test, s, false)
		thenType := r.expressionInContext(node.Consequent, thenScope, false, expected)
		elseType := r.expressionInContext(node.Alternate, elseScope, false, expected)
		thenArray, _ := node.Consequent.(*syntax.Array)
		elseArray, _ := node.Alternate.(*syntax.Array)
		_, _, thenArrayType := r.assignmentArrayType(thenType, thenScope, false)
		_, _, elseArrayType := r.assignmentArrayType(elseType, elseScope, false)
		switch {
		case elseArray != nil && len(elseArray.Elements) == 0 && thenArrayType:
			valueType = thenType
		case thenArray != nil && len(thenArray.Elements) == 0 && elseArrayType:
			valueType = elseType
		case thenType == elseType || r.expressionAssignable(node.Consequent, thenType, elseType):
			valueType = elseType
		case r.expressionAssignable(node.Alternate, elseType, thenType):
			valueType = thenType
		default:
			valueType = joinedTypeUnion([]string{thenType, elseType})
		}
		thenMember := r.expressionType(node.Consequent, thenScope)
		elseMember := r.expressionType(node.Alternate, elseScope)
		if thenMember.scope != nil && sharesDeclarationFile(thenMember.scope, elseMember.scope) {
			r.typeMembers[node] = typeMember{name: valueType, scope: thenMember.scope}
		}
	case *syntax.Comma:
		for _, child := range node.Expressions {
			valueType = r.expression(child, s)
		}
	case *syntax.Spread:
		valueType = r.expression(node.Argument, s)
	case *syntax.Comprehension:
		local, _ := r.iterationScope(node.Iterator, node.Iterable, s, "")
		valueType = arrayTypeName(r.expression(node.Body, local), false)
	case *syntax.If:
		r.expression(node.Condition, s)
		thenType := r.valueBranch(node.ThenBranch, r.conditionScope(node.Condition, s, true))
		elseType := r.valueBranch(node.ElseBranch, r.conditionScope(node.Condition, s, false))
		if thenType == elseType || elseType == "never" {
			valueType = thenType
		} else if thenType == "never" {
			valueType = elseType
		}
	case *syntax.Expression:
		valueType = r.expressionWithAwait(node.Expression, s, node.Kind == syntax.ReturnStatement)
		if node.Kind == syntax.ReturnStatement {
			r.checkReturnContext(node, s)
			r.checkReturn(node, valueType, s.returns)
		}
		if node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement {
			valueType = "never"
		}
	case *syntax.BranchStatement:
		r.checkControlBranch(node, s.control)
		valueType = "never"
	case *syntax.Array:
		expected = expected.comparisonType()
		var elementType string
		for i, child := range node.Elements {
			childType := r.expressionInContext(child, s, false, expectedArrayElement(expected, i))
			if spread, ok := child.(*syntax.Spread); ok {
				childType = r.arraySpreadElement(spread, s)
			}
			if i == 0 {
				elementType = childType
			} else if childType != elementType {
				if primitive := primitiveType(elementType); primitive != "" && primitive == primitiveType(childType) {
					elementType = primitive
				} else {
					elementType = "any"
				}
			}
		}
		if elementType == "" {
			elementType = "any"
		}
		valueType = arrayTypeName(elementType, false)
	case *syntax.Range:
		r.expression(node.Start, s)
		r.expression(node.End, s)
	case *syntax.RegExp:
		valueType = "RegExp"
	}
	if !preservePromise && s.synchronous {
		if _, isReference := node.(*syntax.Identifier); !isReference {
			if awaited := awaitedUtilityType(valueType); awaited != valueType {
				r.AutoAwaited[node] = true
				valueType = awaited
				if member := r.typeMembers[node]; member.scope != nil {
					member.name = awaitedUtilityType(member.name)
					r.typeMembers[node] = member
				}
			}
		}
	}
	r.Types[node] = valueType
	return valueType
}

func (r *Result) valueBranch(node syntax.Node, s *scope) string {
	switch branch := node.(type) {
	case *syntax.Block:
		if len(branch.Body) == 0 {
			return "undefined"
		}
		local := s.child()
		r.statements(branch.Body, local)
		switch last := branch.Body[len(branch.Body)-1].(type) {
		case *syntax.Expression:
			if last.Kind == syntax.ReturnStatement || last.Kind == syntax.ThrowStatement {
				return "never"
			}
			return r.Types[last.Expression]
		case *syntax.BranchStatement:
			return "never"
		}
		return "undefined"
	case nil:
		return "undefined"
	default:
		return r.expression(branch, s)
	}
}
