// Package analysis resolves lexical bindings and primitive types for the Go compiler.
package analysis

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type ImportedType struct {
	Type     string
	Function bool
	Class    bool
}

type Options struct {
	Globals []string
	Imports map[string]ImportedType
}

type Binding struct {
	Name        *syntax.Identifier
	Declaration syntax.Node
	Type        string
	Kind        string
}

type Issue struct {
	Code    string
	Message string
	Range   lexer.Range
}

type Result struct {
	Types                map[syntax.Node]string
	Bindings             map[*syntax.Identifier]*Binding
	Issues               []Issue
	imports              map[string]ImportedType
	Calls                []*syntax.Call
	ImplicitConstructors map[*syntax.Call]bool
	ReceiverNames        map[*syntax.Identifier]bool
	classes              map[string]classMembers
}

type scope struct {
	parent *scope
	names  map[string]*Binding
}

func (s *scope) child() *scope {
	return &scope{parent: s, names: make(map[string]*Binding)}
}

func (s *scope) lookup(name string) *Binding {
	for s != nil {
		if binding := s.names[name]; binding != nil {
			return binding
		}
		s = s.parent
	}
	return nil
}

func Analyze(program *syntax.Program, options Options) *Result {
	result := &Result{
		Types:                make(map[syntax.Node]string),
		Bindings:             make(map[*syntax.Identifier]*Binding),
		imports:              options.Imports,
		ImplicitConstructors: make(map[*syntax.Call]bool),
		ReceiverNames:        make(map[*syntax.Identifier]bool),
		classes:              make(map[string]classMembers),
	}
	globals := &scope{names: make(map[string]*Binding)}
	for _, name := range []string{"console", "globalThis", "Math", "JSON", "Object", "Array", "Number", "String", "Boolean", "Date", "Promise", "Error", "RegExp", "Reflect", "Symbol", "Infinity", "NaN", "parseInt", "parseFloat", "isNaN", "isFinite"} {
		globals.names[name] = &Binding{Type: "any"}
	}
	for _, name := range options.Globals {
		globals.names[name] = &Binding{Type: "any"}
	}
	result.statements(program.Body, globals.child())
	return result
}

func typeName(annotation *syntax.Identifier, fallback string) string {
	if annotation != nil {
		return annotation.Name
	}
	return fallback
}

func (r *Result) bind(s *scope, name *syntax.Identifier, declaration syntax.Node, kind, valueType string) *Binding {
	binding := &Binding{Name: name, Declaration: declaration, Kind: kind, Type: valueType}
	s.names[name.Name] = binding
	r.Bindings[name] = binding
	return binding
}

func declaration(statement syntax.Node) syntax.Node {
	if export, ok := statement.(*syntax.Export); ok {
		return export.Declaration
	}
	return statement
}

func (r *Result) ExportTypes(program *syntax.Program) map[string]ImportedType {
	result := make(map[string]ImportedType)
	for _, statement := range program.Body {
		var name *syntax.Identifier
		switch node := declaration(statement).(type) {
		case *syntax.Variable:
			name = node.Name
		case *syntax.Function:
			name = node.Name
		case *syntax.Class:
			name = node.Name
		}
		if symbol := r.Bindings[name]; symbol != nil {
			result[name.Name] = ImportedType{symbol.Type, symbol.Kind == "function", symbol.Kind == "class"}
		}
	}
	return result
}

func (r *Result) statements(body []syntax.Node, s *scope) {
	// Function declarations are visible throughout their lexical scope.
	for _, node := range body {
		switch statement := declaration(node).(type) {
		case *syntax.Class:
			r.declareClass(statement, s)
		case *syntax.Function:
			r.bind(s, statement.Name, statement, "function", typeName(statement.ReturnType, "any"))
		}
	}
	for _, node := range body {
		r.statement(declaration(node), s)
	}
}

func (r *Result) statement(node syntax.Node, s *scope) {
	switch node := node.(type) {
	case *syntax.Import:
		if node.DefaultImport != nil {
			r.bind(s, node.DefaultImport, node, "import", "any")
		}
		if node.NamespaceImport != nil {
			r.bind(s, node.NamespaceImport, node, "import", "any")
		}
		for _, specifier := range node.Specifiers {
			name := specifier.BoundName()
			kind, valueType := "import", "any"
			if imported, ok := r.imports[name.Name]; ok {
				valueType = imported.Type
				if imported.Function {
					kind = "function"
				} else if imported.Class {
					kind = "class"
				}
			}
			r.bind(s, name, node, kind, valueType)
		}
	case *syntax.Class:
		r.analyzeClass(node, s)
	case *syntax.Variable:
		inferred := r.expression(node.Initializer, s)
		chosen := typeName(node.TypeAnnotation, inferred)
		if node.TypeAnnotation != nil && node.Initializer != nil && !assignable(inferred, chosen) {
			r.addIssue(node.Name, "MYL2002", "Type '%s' is not assignable to type '%s'", inferred, chosen)
			if literal, ok := node.Initializer.(*syntax.Literal); ok {
				value := literal.Value
				if text, ok := value.(lexer.Text); ok {
					value = text.String()
				}
				r.addIssue(literal, "MYL2000", "Nested type mismatch: expression '%v' is '%s' but expected '%s'", value, inferred, chosen)
			}
		}
		r.bind(s, node.Name, node, node.DeclarationKind, chosen)
	case *syntax.Function:
		r.statements(node.Body.Body, r.parameterScope(node.Parameters, s))
	case *syntax.Block:
		r.statements(node.Body, s.child())
	case *syntax.Expression:
		r.expression(node.Expression, s)
	case *syntax.If:
		r.expression(node.Condition, s)
		r.statement(node.ThenBranch, s)
		r.statement(node.ElseBranch, s)
	case *syntax.While:
		r.expression(node.Condition, s)
		r.statement(node.Body, s)
	case *syntax.ForEach:
		iterable := r.expression(node.Iterable, s)
		local := s.child()
		valueType := strings.TrimSuffix(iterable, "[]")
		if valueType == iterable {
			valueType = "any"
		}
		r.bind(local, node.Iterator, node, "const", valueType)
		r.statement(node.Body, local)
	}
}

func (r *Result) parameterScope(parameters []*syntax.Parameter, parent *scope) *scope {
	local := parent.child()
	for _, parameter := range parameters {
		valueType := r.expression(parameter.DefaultValue, local)
		r.bind(local, parameter.Name, parameter, "parameter", typeName(parameter.TypeAnnotation, valueType))
	}
	return local
}

func (r *Result) addIssue(node syntax.Node, code, format string, args ...any) {
	r.Issues = append(r.Issues, Issue{code, fmt.Sprintf(format, args...), node.Location()})
}

func numeric(t string) bool { return t == "int" || t == "number" }

func assignable(from, to string) bool {
	return from == "any" || to == "any" || to == "unknown" || from == to || from == "int" && to == "number"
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
	valueType := "any"
	switch node := node.(type) {
	case nil:
		return valueType
	case *syntax.Literal:
		valueType = literalType(node)
	case syntax.Base:
		switch node.Kind {
		case syntax.NullLiteral:
			valueType = "null"
		case syntax.UndefinedLiteral:
			valueType = "undefined"
		}
	case *syntax.Identifier:
		if binding := s.lookup(node.Name); binding != nil {
			r.Bindings[node] = binding
			if binding.Kind != "function" {
				valueType = binding.Type
			}
			if binding.Kind == "field" || binding.Kind == "method" {
				r.ReceiverNames[node] = true
			}
		} else {
			r.addIssue(node, "MYL2001", "Undefined variable '%s'", node.Name)
		}
	case *syntax.Arrow:
		local := r.parameterScope(node.Parameters, s)
		if body, ok := node.Body.(*syntax.Block); ok {
			r.statements(body.Body, local)
		} else {
			r.expression(node.Body, local)
		}
	case *syntax.Binary:
		left := r.expression(node.Left, s)
		right := r.expression(node.Right, s)
		valueType = binaryType(node, left, right)
	case *syntax.Unary:
		valueType = r.expression(node.Argument, s)
		switch node.Operator {
		case "!":
			valueType = "boolean"
		case "~":
			valueType = "int"
		case "typeof":
			valueType = "string"
		case "void":
			valueType = "undefined"
		}
	case *syntax.Call:
		r.Calls = append(r.Calls, node)
		calleeType := r.expression(node.Callee, s)
		for _, arg := range node.Args {
			r.expression(arg, s)
		}
		switch callee := node.Callee.(type) {
		case *syntax.Identifier:
			if binding := r.Bindings[callee]; binding != nil && (binding.Kind == "function" || binding.Kind == "class" || binding.Kind == "method") {
				valueType = binding.Type
				r.ImplicitConstructors[node] = binding.Kind == "class"
			}
		case *syntax.Member:
			valueType = calleeType
		}
	case *syntax.New:
		valueType = r.expression(node.Callee, s)
		for _, arg := range node.Args {
			r.expression(arg, s)
		}
	case *syntax.Member:
		of := r.expression(node.Object, s)
		if node.Computed {
			r.expression(node.Property, s)
			if strings.HasSuffix(of, "[]") {
				valueType = strings.TrimSuffix(of, "[]")
			}
		} else if name, ok := node.Property.(*syntax.Identifier); ok {
			if member := r.member(of, name.Name); member != nil {
				r.Bindings[name] = member
				valueType = member.Type
			}
		}
	case *syntax.Object:
		for _, property := range node.Properties {
			if property.Computed {
				r.expression(property.Key, s)
			}
			r.expression(property.Value, s)
		}
		valueType = "object"
	case *syntax.Array:
		var elementType string
		for i, child := range node.Elements {
			childType := r.expression(child, s)
			if i == 0 {
				elementType = childType
			} else if childType != elementType {
				elementType = "any"
			}
		}
		if elementType == "" {
			elementType = "any"
		}
		valueType = elementType + "[]"
	case *syntax.Range:
		r.expression(node.Start, s)
		r.expression(node.End, s)
	case *syntax.RegExp:
		valueType = "RegExp"
	}
	r.Types[node] = valueType
	return valueType
}
