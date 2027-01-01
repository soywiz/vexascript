// Package jsemit emits JavaScript from the Go VexaScript AST.
package jsemit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type emitter struct {
	blockStatements         *[]emittedStatement
	decorators              *decoratorRuntime
	analysis                *analysis.Result
	emissionError           *error
	foreignStructs          map[string]bool
	chainReceiver           syntax.Node
	discarded               syntax.Node
	chainReplacement        string
	pipeTopic               string
	bundled                 bool
	compactEnumWrapper      bool
	reemitStaticDependency  bool
	types                   map[syntax.Node]string
	generated               *int
	optionalAssignmentTemps *[]string
	options                 Options
	constructors            map[*syntax.Call]bool
	autoAwaited             map[syntax.Node]bool
	receiverNames           map[*syntax.Identifier]string
	enumReferences          map[*syntax.Identifier]string
	enums                   map[string]*syntax.Enum
	bindings                map[*syntax.Identifier]*analysis.Binding
	delegates               map[*syntax.Variable]analysis.DelegateKind
	lambdaNames             map[*syntax.Arrow]string
	operators               map[syntax.Node]analysis.OperatorCall
	getters                 map[*syntax.Member]string
	extensionCalls          map[*syntax.Call]analysis.ExtensionCall
	control                 *controlEmission
	controlValues           map[syntax.Node]controlValue
}

func newEmitter(result *analysis.Result, options Options) emitter {
	if options.JSXFactory == "" {
		options.JSXFactory = "React.createElement"
	}
	if options.JSXFragmentFactory == "" {
		options.JSXFragmentFactory = "React.Fragment"
	}
	return emitter{
		analysis: result, emissionError: new(error), decorators: &decoratorRuntime{},
		types: result.Types, generated: new(int), options: options,
		constructors: result.ImplicitConstructors, autoAwaited: result.AutoAwaited, receiverNames: result.ReceiverNames,
		enumReferences: result.EnumReferences,
		enums:          result.Enums,
		bindings:       result.Bindings,
		delegates:      result.Delegates,
		lambdaNames:    make(map[*syntax.Arrow]string),
		operators:      result.OperatorCalls,
		getters:        result.GetterCalls,
		extensionCalls: result.ExtensionCalls,
	}
}

type Output struct {
	Code        string
	SourceLines []int
}

type Options struct {
	EmitSourceMap             bool
	RewriteImports            bool
	Conservative              bool
	PreserveSourceLineOffsets bool
	ExperimentalDecorators    bool
	EmitDecoratorMetadata     bool
	JSXFactory                string
	JSXFragmentFactory        string
}

func Emit(program *syntax.Program, result *analysis.Result, options Options) (Output, error) {
	e := newEmitter(result, options).withOptionalAssignmentScope()
	e.decorators.root = program
	e.prepareForeignStructs(program)
	e.lowerControlExpressions(program)
	var segments []string
	var lines []int
	var children []emittedStatement
	if options.EmitSourceMap {
		e.blockStatements = &children
	}
	for _, statement := range program.Body {
		children = children[:0]
		code := e.withDecoratorRuntime(e.statement(statement))
		if code == "" {
			continue
		}
		source := statement.Location()
		for options.PreserveSourceLineOffsets && len(lines) < source.Start.Line {
			segments = append(segments, "")
			lines = append(lines, len(lines))
		}
		segments = append(segments, code)
		lines = appendSourceLines(lines, statement, code, children)
	}
	if declaration := e.optionalAssignmentDeclaration(); declaration != "" {
		segments = append([]string{declaration}, segments...)
		lines = append([]int{0}, lines...)
	}
	if err := *e.emissionError; err != nil {
		return Output{}, err
	}
	return Output{strings.Join(segments, "\n"), lines}, nil
}

func Stringify(value any) ([]byte, error) {
	var output bytes.Buffer
	encoder := json.NewEncoder(&output)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(output.Bytes(), []byte("\n")), nil
}

func emitLiteral(literal *syntax.Literal) string {
	if integer, ok := literal.Value.(syntax.BigInt); ok {
		return integer.String() + "n"
	}
	serialized, err := Stringify(literal.Value)
	if err != nil {
		panic(fmt.Sprintf("serialize scalar literal: %v", err))
	}
	return string(serialized)
}

func (e emitter) emitControlInitializer(node syntax.Node) string {
	return "(() => " + e.lowerControlInitializer(node) + ")()"
}

func (e emitter) arguments(args []syntax.Node) string {
	parts := make([]string, len(args))
	for i, arg := range args {
		parts[i] = e.expression(arg, 0)
	}
	return strings.Join(parts, ", ")
}

func (e emitter) expression(node syntax.Node, parent int) string {
	if value, exists := e.controlValues[node]; exists {
		return wrap(value.code, value.precedence, parent)
	}
	if e.chainReceiver != nil && node == e.chainReceiver {
		return e.chainReplacement
	}
	if e.autoAwaited[node] {
		return wrap("await "+e.expressionValue(node, 14), 14, parent)
	}
	if parent == 15 && syntax.GroupEnd(node) != nil && syntax.IsOptionalChain(node) {
		return "(" + e.expressionValue(node, 0) + ")"
	}
	return e.expressionValue(node, parent)
}

func (e emitter) pipeline(pipe *syntax.Binary) string {
	input := e.expression(pipe.Left, 1)
	// Keep suspension points in their original function. Otherwise a parameter
	// gives closures a fresh, immutable topic for every evaluation.
	suspends := syntax.SomeInFunction(pipe.Right, func(n syntax.Node) bool {
		unary, ok := n.(*syntax.Unary)
		return e.isAwait(n) || ok && (unary.Operator == "yield" || unary.Operator == "yield*")
	})
	var root syntax.Node = pipe.Right
	if suspends && e.decorators.root != nil {
		root = e.decorators.root
	}
	e.pipeTopic = syntax.UnusedIdentifierName(root, e.nextGeneratedSymbol("$$topic"))
	if suspends && e.optionalAssignmentTemps != nil {
		*e.optionalAssignmentTemps = append(*e.optionalAssignmentTemps, e.pipeTopic)
		return "(" + e.pipeTopic + " = " + input + ", " + e.expression(pipe.Right, 0) + ")"
	}
	return "((" + e.pipeTopic + ") => (" + e.expression(pipe.Right, 0) + "))(" + input + ")"
}

func (e emitter) implicitReceiver(lambda *syntax.Arrow) string {
	if lambda == nil {
		return "$this"
	}
	return e.lambdaNames[lambda]
}

func (e emitter) expressionValue(node syntax.Node, parent int) string {
	switch n := node.(type) {
	case *syntax.ReceiverLabel:
		return e.implicitReceiver(e.analysis.ReceiverLabels[n])
	case *syntax.Identifier:
		if n.Name == "%" && e.pipeTopic != "" {
			return e.pipeTopic
		}
		if binding := e.bindings[n]; binding != nil {
			switch binding.Kind {
			case "extensionReceiver":
				return e.implicitReceiver(e.analysis.ReceiverBindings[binding])
			case "extensionMember":
				return e.implicitReceiver(e.analysis.ReceiverBindings[binding]) + "." + n.Name
			case "implicitExtension":
				if getter, lambda, ok := e.analysis.ImplicitProperty(n); ok {
					return getter.RuntimeName + "(" + e.implicitReceiver(lambda) + ")"
				}
			}
		}
		if enum := e.enumReferences[n]; enum != "" {
			return enum + "." + n.Name
		}
		if receiver := e.receiverNames[n]; receiver != "" {
			return receiver + "." + n.Name
		}
		if delegate, ok := e.variableDelegate(n); ok {
			return delegate.read()
		}
		return e.bindingName(n)
	case *syntax.Literal:
		return emitLiteral(n)
	case *syntax.Array:
		return e.array(n)
	case *syntax.Comma:
		return "(" + e.arguments(n.Expressions) + ")"
	case *syntax.Spread:
		return "..." + e.expression(n.Argument, 14)
	case *syntax.Comprehension:
		return e.comprehension(n)
	case *syntax.If:
		return e.emitControlInitializer(n)
	case *syntax.Is:
		precedence := syntax.Precedence("instanceof")
		if n.Right.Kind == syntax.PatternExpression {
			return wrap(e.expression(n.Left, precedence)+" instanceof "+e.expression(n.Right.Operand, precedence), precedence, parent)
		}
		if n.Right.Kind == syntax.PatternType && syntax.PrimitiveMatcher(n.Right.Type.Name) == "" {
			return wrap(e.expression(n.Left, precedence)+" instanceof "+e.bindingName(n.Right.Type), precedence, parent)
		}
		return e.capturedPatternTest(n.Right, e.expression(n.Left, precedence))
	case *syntax.Match:
		return e.match(n)
	case *syntax.JSX:
		tag := quoted(n.TagName)
		if n.Reference != nil {
			tag = e.expression(n.Reference, 0)
		}
		return e.jsxCall(tag, e.jsxProperties(n.Attributes), n.Children)
	case *syntax.Fragment:
		return e.jsxCall(e.options.JSXFragmentFactory, "null", n.Children)
	case *syntax.JSXContainer:
		return e.expression(n.Expression, parent)
	case *syntax.JSXText:
		return quoted(n.Value)
	case *syntax.Object:
		return "{" + e.arguments(n.Properties) + "}"
	case *syntax.ObjectEntry:
		if n.Shorthand {
			if _, assignment := n.Value.(*syntax.Binary); assignment {
				return e.expression(n.Value, 0)
			}
			key := n.Key.(*syntax.Identifier).Name
			value := e.expression(n.Value, 0)
			if key != value {
				return key + ": " + value
			}
			return key
		}
		key := e.expression(n.Key, 0)
		if n.Computed {
			key = "[" + key + "]"
		}
		if n.Method {
			function := n.Value.(*syntax.FunctionValue)
			if n.Accessor != "" {
				key = n.Accessor + " " + key
			} else if function.Async || function.Sync {
				key = "async " + key
			}
			return key + "(" + e.parameters(function.Parameters) + ") " + e.scopedBlock(function.Body)
		}
		return key + ": " + e.expression(n.Value, 0)
	case *syntax.Class:
		return e.class(n)
	case *syntax.FunctionValue:
		prefix := "function"
		if n.Generator {
			prefix += "*"
		}
		if n.Async || n.Sync {
			prefix = "async " + prefix
		}
		if n.Name != nil {
			prefix += " " + n.Name.Name
		}
		return prefix + "(" + e.parameters(n.Parameters) + ") " + e.scopedBlock(n.Body)
	case *syntax.ObjectSpread:
		return "..." + e.expression(n.Argument, 0)
	case *syntax.Assertion:
		text := e.expression(n.Expression, parent)
		if e.reemitStaticDependency {
			return text
		}
		return wrap(text, syntax.Precedence("<"), parent)
	case *syntax.NonNull:
		text := e.expression(n.Expression, parent)
		if e.reemitStaticDependency {
			return text
		}
		return wrap(text, 14, parent)
	case *syntax.Conditional:
		text := e.expression(n.Test, 2) + " ? " + e.expression(n.Consequent, 1) + " : " + e.expression(n.Alternate, 1)
		return wrap(text, 1, parent)
	case *syntax.RegExp:
		return "/" + n.Pattern + "/" + n.Flags
	case syntax.Base:
		switch n.Kind {
		case syntax.NullLiteral:
			return "null"
		case syntax.UndefinedLiteral, syntax.MissingExpression:
			return "undefined"
		case syntax.ArrayHole:
			return ""
		}
	case *syntax.Update:
		if delegate, ok := e.variableDelegate(n.Argument); ok {
			if e.discarded != n {
				return e.delegateWrite(n, delegate)
			}
			operator := "+"
			if n.Operator == "--" {
				operator = "-"
			}
			return wrap(delegate.write(delegate.read()+" "+operator+" 1"), 1, parent)
		}
		if update := e.extensionPropertyWrite(n, n.Argument); update != "" {
			return update
		}
		if write := e.integerWrite(n.Argument, nil, n.Operator[:1], n.Prefix); write != "" {
			return write
		}
		argument := e.expression(n.Argument, 15)
		if n.Prefix {
			return wrap(n.Operator+argument, 14, parent)
		}
		return wrap(argument+n.Operator, 14, parent)
	case *syntax.Unary:
		if id, ok := n.Argument.(*syntax.Identifier); n.Operator == "delete" && ok && id.Name == "%" {
			return "true"
		}
		if n.Operator == "go" {
			return e.expression(n.Argument, parent)
		}
		if resolved, ok := e.operators[n]; ok && resolved.Instance {
			return e.indexCall(n.Argument, nil, resolved.Extension)
		}
		operator := n.Operator
		if len(operator) > 1 {
			operator += " "
		}
		value := e.expression(n.Argument, 14)
		if n.Operator == "+" && strings.HasPrefix(value, "+") || n.Operator == "-" && strings.HasPrefix(value, "-") {
			value = "(" + value + ")"
		}
		if n.Operator == "-" && e.types[n] == "int" {
			return "(" + operator + value + " | 0)"
		}
		if e.types[n] == "long" {
			return "BigInt.asIntN(64, " + operator + value + ")"
		}
		return wrap(operator+value, 14, parent)
	case *syntax.Arrow:
		if n.ContextualObjectLiteral != nil && e.types[n] == "object" {
			return e.expression(n.ContextualObjectLiteral, parent)
		}
		parameters := e.parameters(n.Parameters)
		alias := ""
		if receiver, exists := e.analysis.ReceiverLambdas[n]; exists {
			name := syntax.ReceiverName(receiver.Label, *e.generated)
			*e.generated++
			e.lambdaNames[n] = name
			if receiver.ImplicitAlias {
				alias = "const it = " + name + ";"
				parameters = name
			} else if parameters == "" {
				parameters = name
			} else {
				parameters = name + ", " + parameters
			}
		}
		text := "(" + parameters + ") => "
		if n.Async || n.Sync {
			text = "async " + text
		}
		var lowered string
		if e.control != nil {
			lowered = e.control.arrowBodies[n]
		}
		if body, block := n.Body.(*syntax.Block); block || lowered != "" {
			if lowered == "" {
				lowered = e.scopedBlock(body)
			}
			if alias != "" {
				lowered = "{\n" + alias + lowered[1:]
			}
			text += lowered
		} else {
			bodyEmitter := e.withOptionalAssignmentScope()
			if parameters != "" {
				bodyEmitter = bodyEmitter.withGeneratedSymbolScope()
			}
			bodyText := bodyEmitter.expression(n.Body, 0)
			if declaration := bodyEmitter.optionalAssignmentDeclaration(); declaration != "" {
				if alias != "" {
					declaration = alias + "\n" + declaration
				}
				bodyText = controlBlock([]string{declaration, "return " + bodyText + ";"})
			} else if alias != "" {
				bodyText = "{ " + alias + " return " + bodyText + "; }"
			} else if strings.HasPrefix(bodyText, "{") {
				bodyText = "(" + bodyText + ")"
			}
			text += bodyText
		}
		return wrap(text, 1, parent)
	case *syntax.Range:
		comparison := "<="
		if n.Exclusive {
			comparison = "<"
		}
		return "(function*(s, e) { for (let n = s; n " + comparison +
			" e; n++) yield n })(" + e.expression(n.Start, 0) + ", " + e.expression(n.End, 0) + ")"
	case *syntax.Binary:
		if n.Operator == "|>" {
			return e.pipeline(n)
		}
		return e.binary(n, parent)
	case *syntax.PropertyReference:
		name := e.nextGeneratedSymbol("$$propertyReceiver")
		property := n.Property.Name
		return "((" + name + ") => ({name: " + quoted(property) + ", get value() { return " +
			name + "." + property + "; }, set value(__$propertyValue) { " + name + "." + property +
			" = __$propertyValue; }}))(" + e.expression(n.Object, 0) + ")"
	case *syntax.Member:
		if getter, ok := e.analysis.IndexReads[n]; ok {
			return e.indexCall(n.Object, n.Indices(), getter)
		}
		if getter := e.getters[n]; getter != "" {
			return e.extensionCall(getter, e.expression(n.Object, 0), nil, n.Optional)
		}
		of := e.expression(n.Object, 15)
		if literal, ok := n.Object.(*syntax.Literal); ok && literal.Kind == syntax.IntLiteral {
			of = "(" + of + ")"
		}
		dot := "."
		if n.Optional {
			dot = "?."
		}
		if n.Computed {
			if name, ok := strings.CutPrefix(e.types[n.Object], "enum:"); ok && e.enums[name] != nil {
				return e.enumLookup(e.enums[name], of, e.expression(n.Property, 0))
			}
			if !n.Optional {
				dot = ""
			}
			return of + dot + "[" + e.expression(n.Property, 0) + "]"
		}
		return of + dot + e.expression(n.Property, 0)
	case *syntax.New:
		callee := e.expression(n.Callee, 15)
		base := runtimeOperand(n.Callee)
		for {
			member, ok := base.(*syntax.Member)
			if !ok {
				break
			}
			base = runtimeOperand(member.Object)
		}
		if _, call := base.(*syntax.Call); call {
			callee = "(" + callee + ")"
		}
		return "new " + callee + "(" + e.callArguments(n.Callee, n.Args) + ")"
	case *syntax.Chain:
		name := e.nextGeneratedSymbol("$$chain")
		receiver := e.expression(n.Receiver, 0)
		e.chainReceiver, e.chainReplacement = n.Receiver, name
		operations := make([]string, len(n.Operations))
		for i, operation := range n.Operations {
			operations[i] = e.expression(operation, 0) + ";"
		}
		return "((" + name + ") => { " + strings.Join(operations, " ") + " return " + name + "; })(" + receiver + ")"
	case *syntax.NamedArgument:
		return e.expression(n.Value, parent)
	case *syntax.Call:
		if n.TemplateParts != nil {
			var template strings.Builder
			template.WriteString(e.expression(n.Callee, 15))
			template.WriteByte('`')
			for index, part := range n.TemplateParts {
				if index != 0 {
					template.WriteString("${")
					template.WriteString(e.expression(n.Args[index-1], 0))
					template.WriteByte('}')
				}
				template.WriteString(part.String())
			}
			template.WriteByte('`')
			return template.String()
		}
		if e.bundled {
			if _, ok := n.StaticImportPath(); ok {
				return "__vexaImport(" + e.arguments(n.Args) + ")"
			}
		}
		if name, ok := n.Callee.(*syntax.Identifier); ok && len(n.Args) == 0 {
			if expression := vexascript.HostIntrinsics[name.Name]; expression != "" {
				return expression
			}
		}
		if code, inlined := e.inlineCall(n); inlined {
			return code
		}
		if n.ReceiverBlockShorthand {
			receiver := e.expression(n.Callee, 0)
			body := e.expression(n.Args[0], 0)
			if n.Optional {
				return "(($$receiver_block) => $$receiver_block == null ? undefined : (($$receiver_block_value) => { (" + body + ")($$receiver_block_value); return $$receiver_block_value; })($$receiver_block))(" + receiver + ")"
			}
			return "(($$receiver_block) => { (" + body + ")($$receiver_block); return $$receiver_block; })(" + receiver + ")"
		}
		if extension, ok := e.extensionCalls[n]; ok {
			receiver := e.implicitReceiver(extension.Lambda)
			if extension.Receiver != nil {
				receiver = e.expression(extension.Receiver, 15)
			}
			member, explicit := n.Callee.(*syntax.Member)
			return e.extensionCall(extension.Name, receiver, n.Args, explicit && member.Optional)
		}
		if id, ok := n.Callee.(*syntax.Identifier); ok && id.Name == "int" && len(n.Args) == 1 {
			if binding := e.bindings[id]; binding != nil && binding.Name == nil {
				return "(" + e.expression(n.Args[0], syntax.Precedence("|")+1) + " | 0)"
			}
		}
		call := e.expression(n.Callee, 15)
		if overload, ok := e.analysis.OverloadedCalls[n]; ok {
			call = overload.RuntimeName
		}
		if e.constructors[n] {
			call = "new " + call
		}
		if n.Optional {
			call += "?."
		}
		return call + "(" + e.callArguments(n.Callee, n.Args) + ")"
	}
	panic(fmt.Sprintf("cannot emit expression %T", node))
}

func wrap(code string, precedence, parent int) string {
	if precedence < parent {
		return "(" + code + ")"
	}
	return code
}

func (e emitter) extensionCall(name, receiver string, args []syntax.Node, optional bool) string {
	arguments := ""
	if len(args) > 0 {
		arguments = ", " + e.arguments(args)
	}
	if !optional {
		return name + "(" + receiver + arguments + ")"
	}
	// Keep argument evaluation lazy and in the caller's async or generator scope.
	return e.withAssignmentTemps(func(scope emitter) string {
		temp := scope.nextOptionalAssignmentTemp()
		return "(" + temp + " = " + receiver + ", " + temp + " == null ? undefined : " + name + "(" + temp + arguments + "))"
	})
}

func runtimeOperand(node syntax.Node) syntax.Node {
	for {
		switch n := node.(type) {
		case *syntax.Assertion:
			node = n.Expression
		case *syntax.NonNull:
			node = n.Expression
		default:
			return node
		}
	}
}

// JavaScript requires an explicit group at a boundary between ?? and && or ||.
func logicalOperandPrecedence(operator string, operand syntax.Node, precedence int) int {
	child, ok := runtimeOperand(operand).(*syntax.Binary)
	if ok && (operator == "??" && (child.Operator == "&&" || child.Operator == "||") ||
		(operator == "||" || operator == "&&") && child.Operator == "??") {
		return syntax.Precedence("&&") + 1
	}
	return precedence
}

func (e emitter) binary(node *syntax.Binary, parent int) string {
	if node.Kind == syntax.AssignmentExpression {
		if delegate, ok := e.variableDelegate(node.Left); ok {
			if e.discarded != node || node.Operator == "&&=" || node.Operator == "||=" || node.Operator == "??=" {
				return e.delegateWrite(node, delegate)
			}
			if _, overloaded := e.operators[node]; !overloaded {
				if node.Operator == "=" {
					return delegate.write(e.expression(node.Right, syntax.Precedence("=")))
				}
				op := strings.TrimSuffix(node.Operator, "=")
				return delegate.write(delegate.read() + " " + op + " " + e.expression(node.Right, syntax.Precedence(op)+1))
			}
		}
		if write := e.extensionPropertyWrite(node, node.Left); write != "" {
			return write
		}
	}
	if setter, ok := e.analysis.IndexWrites[node]; ok {
		member := node.Left.(*syntax.Member)
		return e.indexCall(member.Object, append([]syntax.Node{node.Right}, member.Indices()...), setter)
	}
	if resolved, ok := e.operators[node]; ok {
		if member, ok := runtimeOperand(node.Left).(*syntax.Member); ok && node.Kind == syntax.AssignmentExpression {
			if _, simple := member.Object.(*syntax.Identifier); member.Computed || !simple {
				return e.memberWrite(member, func(scope emitter, ref string) string {
					return ref + " = " + operatorCallText(resolved, ref, scope.expression(node.Right, syntax.Precedence("=")))
				})
			}
		}
		call := e.operatorCall(node, resolved)
		if node.Kind == syntax.AssignmentExpression {
			precedence := syntax.Precedence("=")
			if delegate, delegated := e.variableDelegate(node.Left); delegated {
				return wrap(delegate.write(call), precedence, parent)
			}
			return wrap(e.expression(node.Left, precedence)+" = "+call, precedence, parent)
		}
		return call
	}
	operator := node.Operator
	precedence := syntax.Precedence(operator)
	leftPrecedence, rightPrecedence := precedence, precedence+1
	if syntax.RightAssociative(operator) {
		leftPrecedence, rightPrecedence = precedence+1, precedence
	}
	if operator == "??" || operator == "||" || operator == "&&" {
		leftPrecedence = logicalOperandPrecedence(operator, node.Left, leftPrecedence)
		rightPrecedence = logicalOperandPrecedence(operator, node.Right, rightPrecedence)
	}
	if operator == "**" {
		if _, ok := runtimeOperand(node.Left).(*syntax.Unary); ok {
			leftPrecedence = 15
		}
	}
	if member, ok := node.Left.(*syntax.Member); ok && node.Kind == syntax.AssignmentExpression && syntax.IsOptionalChain(member) {
		return e.optionalAssignment(member, node.Right, operator)
	}
	if node.Kind == syntax.AssignmentExpression && operator != "=" {
		if write := e.integerWrite(node.Left, node.Right, strings.TrimSuffix(operator, "="), false); write != "" {
			return wrap(write, precedence, parent)
		}
	}
	left := e.expression(node.Left, leftPrecedence)
	right := e.expression(node.Right, rightPrecedence)
	intOperands := e.types[node.Left] == "int" && e.types[node.Right] == "int"
	switch {
	case operator == "*" && intOperands:
		return intOperation(left, operator, right)
	case operator == "\\":
		return wrap(intOperation(left, "/", right), syntax.Precedence("|"), parent)
	case intOperands && (operator == "/" || operator == "+" || operator == "-"):
		return wrap(intOperation(left, operator, right), syntax.Precedence("|"), parent)
	case operator == "<=>":
		return "(($l, $r) => $l < $r ? -1 : $l > $r ? 1 : 0)(" + left + ", " + right + ")"
	case operator == "is":
		operator = "instanceof"
	}
	code := left + " " + operator + " " + right
	if e.types[node] == "long" {
		switch operator {
		case "+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>":
			return "BigInt.asIntN(64, " + code + ")"
		}
	}
	return wrap(code, precedence, parent)
}

func intOperation(left, op, right string) string {
	if op == "*" {
		return "Math.imul(" + left + ", " + right + ")"
	}
	if op == "/" {
		return "(" + left + " / " + right + ") | 0"
	}
	return left + " " + op + " " + right + " | 0"
}

// Cache member receivers and computed keys so a compound write uses one reference.
func (e emitter) integerWrite(target, operand syntax.Node, op string, prefix bool) string {
	left := runtimeOperand(target)
	update := operand == nil
	intOperands := (op == "+" || op == "-" || op == "/" || op == "*") && e.types[left] == "int" && (update || e.types[operand] == "int")
	if !intOperands && e.types[left] != "long" {
		return ""
	}
	switch op {
	case "+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>":
	default:
		return ""
	}
	write := func(scope emitter, target string) string {
		right := "1"
		if !update {
			right = scope.expression(operand, syntax.Precedence("="))
			if op != "*" || !intOperands {
				right = "(" + right + ")"
			}
		} else if !intOperands {
			right = "1n"
		}
		operation := func(value string) string {
			if intOperands {
				return intOperation(value, op, right)
			}
			return "BigInt.asIntN(64, " + value + " " + op + " " + right + ")"
		}
		if !update {
			return target + " = " + operation(target)
		}
		if prefix {
			return "(" + target + " = " + operation(target) + ")"
		}
		previous := scope.nextOptionalAssignmentTemp()
		return "(" + previous + " = " + target + ", " + target + " = " + operation(previous) + ", " + previous + ")"
	}
	switch target := left.(type) {
	case *syntax.Identifier:
		name := e.expression(target, 0)
		if update && !prefix {
			return e.withAssignmentTemps(func(scope emitter) string { return write(scope, name) })
		}
		return write(e, name)
	case *syntax.Member:
		return e.memberWrite(target, write)
	}
	return ""
}

func (e emitter) memberWrite(target *syntax.Member, write func(emitter, string) string) string {
	return e.withAssignmentTemps(func(scope emitter) string {
		receiver, init := "super", ""
		if id, ok := target.Object.(*syntax.Identifier); !ok || id.Name != "super" {
			receiver = scope.nextOptionalAssignmentTemp()
			init = receiver + " = " + scope.expression(target.Object, syntax.Precedence("=")) + ", "
		}
		if property, ok := target.Property.(*syntax.Identifier); !target.Computed && ok {
			return "(" + init + write(scope, receiver+"."+property.Name) + ")"
		}
		key := scope.nextOptionalAssignmentTemp()
		return "(" + init + key + " = " + scope.expression(target.Property, syntax.Precedence("=")) + ", " + write(scope, receiver+"["+key+"]") + ")"
	})
}

func (e emitter) indexCall(receiver syntax.Node, arguments []syntax.Node, operator analysis.Extension) string {
	if operator.Instance {
		return e.expression(receiver, 15) + "." + operator.RuntimeName + "(" + e.arguments(arguments) + ")"
	}
	return operator.RuntimeName + "(" + e.arguments(append([]syntax.Node{receiver}, arguments...)) + ")"
}

func (e emitter) operatorCall(node *syntax.Binary, operator analysis.OperatorCall) string {
	precedence := 0
	if operator.Instance {
		precedence = 15
	}
	return operatorCallText(operator, e.expression(node.Left, precedence), e.expression(node.Right, 0))
}

func operatorCallText(operator analysis.OperatorCall, left, right string) string {
	call := operator.RuntimeName + "(" + left + ", " + right + ")"
	if operator.Instance {
		call = left + "." + operator.RuntimeName + "(" + right + ")"
	}
	if operator.Negate {
		return "!(" + call + ")"
	}
	if operator.Comparison != "" {
		return "(" + call + " " + operator.Comparison + " 0)"
	}
	return call
}

func (e emitter) parameters(parameters []*syntax.Parameter) string {
	parameters = syntax.ValueParameters(parameters)
	names := make([]string, len(parameters))
	for i, param := range parameters {
		names[i] = e.binding(param.Name)
		if param.Rest {
			names[i] = "..." + names[i]
		}
		if param.DefaultValue != nil {
			names[i] += " = " + e.expression(param.DefaultValue, 0)
		}
	}
	return strings.Join(names, ", ")
}

func (e emitter) statement(node syntax.Node) string {
	if code, lowered := e.lowerControlStatement(node); lowered {
		return code
	}
	switch n := node.(type) {
	case *syntax.TypeAlias, *syntax.Interface, *syntax.AnnotationStatement:
		return ""
	case *syntax.Enum:
		return e.enum(n)
	case *syntax.Namespace:
		return e.namespace(n)
	case *syntax.Label:
		return n.Label.Name + ": " + e.statement(n.Body)
	case *syntax.BranchStatement:
		name := "break"
		if n.Kind == syntax.ContinueStatement {
			name = "continue"
		}
		if n.Label != nil {
			name += " " + n.Label.Name
		}
		return name + ";"
	case *syntax.Class:
		return e.class(n)
	case *syntax.Import:
		return e.importCode(n, false, e.options.RewriteImports)
	case *syntax.Variable:
		if n.Declared {
			return ""
		}
		if n.ReceiverType != nil {
			return e.extensionProperty(n, "")
		}
		return e.variableStatement(n)
	case *syntax.Function:
		if n.Declared || n.MissingBody {
			return ""
		}
		prefix := ""
		if n.Async || n.Sync {
			prefix = "async "
		}
		parameters := e.parameters(n.Parameters)
		if n.ReceiverType != nil {
			if parameters == "" {
				parameters = "$this"
			} else {
				parameters = "$this, " + parameters
			}
		}
		keyword := "function"
		if n.Generator {
			keyword += "*"
		}
		return prefix + keyword + " " + e.functionName(n) + "(" + parameters + ") " + e.scopedBlock(n.Body)
	case *syntax.Export:
		return e.exportCode(n)
	case *syntax.Block:
		return e.block(n.Body)
	case *syntax.Try:
		return e.try(n)
	case *syntax.ForLoop:
		return e.forLoop(n)
	case *syntax.Expression:
		if n.Kind == syntax.ThrowStatement {
			return "throw " + e.expression(n.Expression, 0) + ";"
		}
		if n.Kind == syntax.DeferStatement {
			return e.block([]syntax.Node{n})
		}
		if n.Kind == syntax.ReturnStatement {
			if n.Expression == nil {
				return "return;"
			}
			return "return " + e.expression(n.Expression, 0) + ";"
		}
		e.discarded = n.Expression
		text := e.expression(n.Expression, 0)
		if assignment, ok := n.Expression.(*syntax.Binary); ok && assignment.Operator == "=" {
			switch assignment.Left.(type) {
			case *syntax.Object, *syntax.Array:
				text = "(" + text + ")"
			}
		}
		return text + ";"
	case *syntax.If:
		text := "if (" + e.expression(n.Condition, 0) + ") " + e.statement(n.ThenBranch)
		if n.ElseBranch != nil {
			text += " else " + e.statement(n.ElseBranch)
		}
		return text
	case *syntax.While:
		return "while (" + e.expression(n.Condition, 0) + ") " + e.statement(n.Body)
	case *syntax.With:
		return "with (" + e.expression(n.Object, 0) + ") " + e.statement(n.Body)
	case *syntax.DoWhile:
		return "do " + e.statement(n.Body) + " while (" + e.expression(n.Condition, 0) + ");"
	case *syntax.Switch:
		lines := []string{"switch (" + e.expression(n.Discriminant, 0) + ") {"}
		if len(n.Cases) == 0 {
			return lines[0] + "}"
		}
		for _, clause := range n.Cases {
			if clause.Test == nil {
				lines = append(lines, "default:")
			} else {
				lines = append(lines, "case "+e.expression(clause.Test, 0)+":")
			}
			for _, child := range clause.Consequent {
				if code := e.statement(child); code != "" {
					lines = append(lines, code)
				}
			}
		}
		return strings.Join(append(lines, "}"), "\n")
	case *syntax.ForEach:
		body := e.statement(n.Body)
		identifier, single := n.Iterator.(*syntax.Identifier)
		assignment := false
		if single {
			binding := e.analysis.Bindings[identifier]
			assignment = n.TypeScript || binding != nil && binding.Name != identifier
		}
		if interval, ok := n.Iterable.(*syntax.Range); ok && single && !assignment && !n.IsAwait && n.IterationKind == "of" && !e.options.Conservative && e.controlValues[n.Iterable].code == "" {
			iterator := identifier.Name
			comparison := "<="
			if interval.Exclusive {
				comparison = "<"
			}
			initializer := iterator + " = " + e.expression(interval.Start, 0)
			end := e.expression(interval.End, 0)
			if _, literal := interval.End.(*syntax.Literal); !literal {
				bound := syntax.UnusedIdentifierName(n, "$$rangeEnd")
				initializer += ", " + bound + " = " + end
				end = bound
			}
			return "for (let " + initializer + "; " + iterator + " " + comparison + " " + end + "; " + iterator + "++) " + body
		}
		prefix := "for "
		if n.IsAwait || e.analysis.AsyncForStatements[n] {
			prefix += "await "
		}
		iterator, kind := e.iterator(n.Iterator), n.IterationKind
		if assignment {
			iterator = identifier.Name
		} else if kind == "in" && single {
			kind = "of"
		}
		source := e.expression(n.Iterable, 0)
		if _, interval := n.Iterable.(*syntax.Range); interval {
			if variable, ok := n.Iterator.(*syntax.Variable); ok {
				if id, ok := variable.Name.(*syntax.Identifier); ok && syntax.ContainsIdentifier(n.Iterable, id.Name) {
					item := syntax.UnusedIdentifierName(n, "$$rangeItem")
					return prefix + "(const " + item + " of " + source + ") { " + iterator + " = " + item + "; " + body + " }"
				}
			}
		}
		return prefix + "(" + iterator + " " + kind + " " + source + ") " + body
	case *syntax.Base:
		return e.statement(*n)
	case syntax.Base:
		switch n.Kind {
		case syntax.EmptyStatement:
			return ";"
		case syntax.DebuggerStatement:
			return "debugger;"
		}
	}
	panic(fmt.Sprintf("cannot emit statement %T", node))
}

func (e emitter) extensionProperty(property *syntax.Variable, prefix string) string {
	if len(property.Accessors) == 0 {
		return prefix + "const " + property.GetterRuntimeName() + " = ($this) => " + e.expression(property.Initializer, 0) + ";"
	}
	var getter, setter *syntax.Method
	for _, accessor := range property.Accessors {
		if accessor.Accessor == "get" && getter == nil {
			getter = accessor
		} else if accessor.Accessor == "set" && setter == nil {
			setter = accessor
		}
	}
	var statements []string
	if getter != nil {
		statements = append(statements, prefix+"const "+property.GetterRuntimeName()+" = ($this) => "+e.scopedBlock(getter.Body)+";")
	}
	if setter != nil {
		statements = append(statements, prefix+"const "+property.SetterRuntimeName()+" = ($this, "+e.parameters(setter.Parameters)+") => "+
			e.scopedBlock(setter.Body)+";")
	}
	return strings.Join(statements, "\n")
}
