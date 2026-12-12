// Package jsemit emits JavaScript from the Go VexaScript AST.
package jsemit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

type emitter struct {
	types          map[syntax.Node]string
	generated      *int
	rewriteImports bool
	constructors   map[*syntax.Call]bool
	receiverNames  map[*syntax.Identifier]bool
	conservative   bool
}

func newEmitter(result *analysis.Result) emitter {
	return emitter{
		types: result.Types, generated: new(int),
		constructors: result.ImplicitConstructors, receiverNames: result.ReceiverNames,
	}
}

type Output struct {
	Code        string
	SourceLines []int
}

type Options struct {
	RewriteImports bool
	Conservative   bool
}

func Emit(program *syntax.Program, result *analysis.Result, options Options) Output {
	e := newEmitter(result)
	e.rewriteImports = options.RewriteImports
	e.conservative = options.Conservative
	var segments []string
	var lines []int
	for _, statement := range program.Body {
		code := e.statement(statement)
		if code == "" {
			continue
		}
		segments = append(segments, code)
		source := statement.Location()
		for line := range 1 + strings.Count(code, "\n") {
			lines = append(lines, min(source.Start.Line+line, source.End.Line))
		}
	}
	return Output{strings.Join(segments, "\n"), lines}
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

func (e emitter) arguments(args []syntax.Node) string {
	parts := make([]string, len(args))
	for i, arg := range args {
		parts[i] = e.expression(arg, 0)
	}
	return strings.Join(parts, ", ")
}

func (e emitter) expression(node syntax.Node, parent int) string {
	switch n := node.(type) {
	case *syntax.Identifier:
		if e.receiverNames[n] {
			return "this." + n.Name
		}
		return n.Name
	case *syntax.Literal:
		return emitLiteral(n)
	case *syntax.Array:
		emitted := e.arguments(n.Elements)
		if len(n.Elements) > 0 {
			if last, ok := n.Elements[len(n.Elements)-1].(syntax.Base); ok && last.Kind == syntax.ArrayHole {
				emitted += ","
			}
		}
		return "[" + emitted + "]"
	case *syntax.Object:
		properties := make([]string, len(n.Properties))
		for i, entry := range n.Properties {
			if entry.Shorthand {
				properties[i] = entry.Key.(*syntax.Identifier).Name
				continue
			}
			key := e.expression(entry.Key, 0)
			if entry.Computed {
				key = "[" + key + "]"
			}
			properties[i] = key + ": " + e.expression(entry.Value, 0)
		}
		return "{" + strings.Join(properties, ", ") + "}"
	case *syntax.RegExp:
		return "/" + n.Pattern + "/" + n.Flags
	case syntax.Base:
		switch n.Kind {
		case syntax.NullLiteral:
			return "null"
		case syntax.UndefinedLiteral:
			return "undefined"
		case syntax.ArrayHole:
			return ""
		}
	case *syntax.Unary:
		operator := n.Operator
		if len(operator) > 1 {
			operator += " "
		}
		value := e.expression(n.Argument, 14)
		if n.Operator == "+" && strings.HasPrefix(value, "+") || n.Operator == "-" && strings.HasPrefix(value, "-") {
			value = "(" + value + ")"
		}
		return wrap(operator+value, 14, parent)
	case *syntax.Arrow:
		text := "(" + e.parameters(n.Parameters) + ") => "
		if block, ok := n.Body.(*syntax.Block); ok {
			text += e.statement(block)
		} else {
			text += e.expression(n.Body, 0)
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
		return e.binary(n, parent)
	case *syntax.Member:
		of := e.expression(n.Object, 15)
		if literal, ok := n.Object.(*syntax.Literal); ok && literal.Kind == syntax.IntLiteral {
			of = "(" + of + ")"
		}
		dot := "."
		if n.Optional {
			dot = "?."
		}
		if n.Computed {
			if !n.Optional {
				dot = ""
			}
			return of + dot + "[" + e.expression(n.Property, 0) + "]"
		}
		return of + dot + e.expression(n.Property, 0)
	case *syntax.New:
		return "new " + e.expression(n.Callee, 15) + "(" + e.arguments(n.Args) + ")"
	case *syntax.Call:
		call := e.expression(n.Callee, 15)
		if e.constructors[n] {
			call = "new " + call
		}
		if n.Optional {
			call += "?."
		}
		return call + "(" + e.arguments(n.Args) + ")"
	}
	panic(fmt.Sprintf("cannot emit expression %T", node))
}

func wrap(code string, precedence, parent int) string {
	if precedence < parent {
		return "(" + code + ")"
	}
	return code
}

func (e emitter) binary(node *syntax.Binary, parent int) string {
	operator := node.Operator
	precedence := syntax.Precedence(operator)
	leftPrecedence, rightPrecedence := precedence, precedence+1
	if syntax.RightAssociative(operator) {
		leftPrecedence, rightPrecedence = precedence+1, precedence
	}
	if operator == "**" {
		if _, ok := node.Left.(*syntax.Unary); ok {
			leftPrecedence = 15
		}
	}
	left := e.expression(node.Left, leftPrecedence)
	right := e.expression(node.Right, rightPrecedence)
	intOperands := e.types[node.Left] == "int" && e.types[node.Right] == "int"
	switch {
	case operator == "*" && intOperands:
		return "Math.imul(" + left + ", " + right + ")"
	case operator == "\\" || operator == "/" && intOperands:
		return wrap("("+left+" / "+right+") | 0", syntax.Precedence("|"), parent)
	case operator == "<=>":
		return "(($l, $r) => $l < $r ? -1 : $l > $r ? 1 : 0)(" + left + ", " + right + ")"
	case operator == "is":
		operator = "instanceof"
	}
	return wrap(left+" "+operator+" "+right, precedence, parent)
}

func (e emitter) parameters(parameters []*syntax.Parameter) string {
	names := make([]string, len(parameters))
	for i, param := range parameters {
		names[i] = param.Name.Name
		if param.DefaultValue != nil {
			names[i] += " = " + e.expression(param.DefaultValue, 0)
		}
	}
	return strings.Join(names, ", ")
}

func (e emitter) statement(node syntax.Node) string {
	switch n := node.(type) {
	case *syntax.Class:
		return e.class(n)
	case *syntax.Import:
		return e.importCode(n, false, e.rewriteImports)
	case *syntax.Variable:
		kind := n.DeclarationKind
		if kind == "val" {
			kind = "const"
		}
		declaration := kind + " " + n.Name.Name
		if n.Initializer != nil {
			declaration += " = " + e.expression(n.Initializer, 0)
		}
		return declaration + ";"
	case *syntax.Function:
		prefix := ""
		if n.Async {
			prefix = "async "
		}
		return prefix + "function " + n.Name.Name + "(" + e.parameters(n.Parameters) + ") " + e.statement(n.Body)
	case *syntax.Export:
		return "export " + e.statement(n.Declaration)
	case *syntax.Block:
		if len(n.Body) == 0 {
			return "{}"
		}
		var body []string
		for _, child := range n.Body {
			body = append(body, e.statement(child))
		}
		return "{\n" + strings.Join(body, "\n") + "\n}"
	case *syntax.Expression:
		if n.Kind == syntax.ReturnStatement {
			if n.Expression == nil {
				return "return;"
			}
			return "return " + e.expression(n.Expression, 0) + ";"
		}
		return e.expression(n.Expression, 0) + ";"
	case *syntax.If:
		text := "if (" + e.expression(n.Condition, 0) + ") " + e.statement(n.ThenBranch)
		if n.ElseBranch != nil {
			text += " else " + e.statement(n.ElseBranch)
		}
		return text
	case *syntax.While:
		return "while (" + e.expression(n.Condition, 0) + ") " + e.statement(n.Body)
	case *syntax.ForEach:
		iterator := n.Iterator.Name
		body := e.statement(n.Body)
		if interval, ok := n.Iterable.(*syntax.Range); ok && n.IterationKind == "of" && !e.conservative {
			comparison := "<="
			if interval.Exclusive {
				comparison = "<"
			}
			return "for (let " + iterator + " = " + e.expression(interval.Start, 0) + "; " +
				iterator + " " + comparison + " " + e.expression(interval.End, syntax.Precedence(comparison)+1) +
				"; " + iterator + "++) " + body
		}
		return "for (const " + iterator + " of " + e.expression(n.Iterable, 0) + ") " + body
	case syntax.Base:
		switch n.Kind {
		case syntax.EmptyStatement:
			return ";"
		case syntax.BreakStatement:
			return "break;"
		case syntax.ContinueStatement:
			return "continue;"
		}
	}
	panic(fmt.Sprintf("cannot emit statement %T", node))
}
