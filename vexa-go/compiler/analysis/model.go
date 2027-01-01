package analysis

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ImportedType struct {
	Type        string
	Function    bool
	Class       bool
	classInfo   *classMembers
	resultShape *typeShape
	member      typeMember
	Overloads   []Overload
}

type Options struct {
	Globals                []string
	Imports                map[string]ImportedType
	Extensions             []Extension
	ReexportedExtensions   map[*syntax.ExportBinding][]*Extension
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
	resultShape      *typeShape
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
	LiteralContexts         []LiteralContext
	objectValueTypes        map[*syntax.ObjectEntry]typeMember
	objectTypes             map[*syntax.Object]typeMember
	Types                   map[syntax.Node]string
	typeMembers             map[syntax.Node]typeMember
	pipeTopic               typeMember
	Bindings                map[*syntax.Identifier]*Binding
	Delegates               map[*syntax.Variable]DelegateKind
	Issues                  []Issue
	CrossFileIssues         []Issue
	imports                 map[string]ImportedType
	importTypeUses          map[*Binding]bool
	Calls                   []*syntax.Call
	BaseFactories           map[*syntax.Identifier]*syntax.Call
	ImplicitConstructors    map[*syntax.Call]bool
	selectedConstructors    map[syntax.Node]*syntax.Method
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
	ImportedExtensions      map[string][]*Extension
	ReexportedExtensions    map[*syntax.ExportBinding][]*Extension
	ExportedExtensions      map[string][]*Extension
	extensions              map[string][]*Extension
	ReceiverLambdas         map[*syntax.Arrow]ReceiverLambda
	ReceiverLabels          map[*syntax.ReceiverLabel]*syntax.Arrow
	implicitExtensions      map[*Binding]implicitExtension
	initializing            map[*Binding]int
	generators              []*yieldInference
	pendingYields           []yieldValidation
}
