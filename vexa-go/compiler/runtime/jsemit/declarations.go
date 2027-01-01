package jsemit

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Type annotations are stored as text. Quoted literals, property names and
// conditional types must survive the conversion to TypeScript syntax.
var declarationToken = regexp.MustCompile(`"(\\.|[^"\\])*"|\x27(\\.|[^\x27\\])*\x27|\x60(\\.|[^\x60\\])*\x60|[\w$]+|\?`)

func declarationType(name string) string {
	var out strings.Builder
	last := 0
	for _, pos := range declarationToken.FindAllStringIndex(name, -1) {
		token := name[pos[0]:pos[1]]
		tail := strings.TrimSpace(name[pos[1]:])
		switch {
		case token == "?" && strings.HasPrefix(tail, "[]") && pos[0] > 0 && name[pos[0]-1] != ' ':
			before := out.String() + name[last:pos[0]]
			start := len(before)
			depth := 0
			for start > 0 {
				c := before[start-1 : start]
				if depth == 0 && strings.ContainsAny(c, " ,;:<({[|&") {
					break
				}
				if strings.ContainsAny(c, ">)]}") {
					depth++
				}
				if strings.ContainsAny(c, "<([{") {
					depth--
				}
				start--
			}
			out.Reset()
			out.WriteString(before[:start] + "(" + before[start:] + " | undefined)")
			last = pos[1]
			continue
		case token == "?":
			if tail == "" || strings.ContainsAny(tail[:1], ",>)]};|&") {
				token = " | undefined"
			}
		case pos[0] > 0 && name[pos[0]-1] == '.':
		case (strings.HasPrefix(tail, ":") || strings.HasPrefix(tail, "?:")) && declarationKey.MatchString(name[:pos[0]]):
		case token == "int":
			token = "number"
		case token == "long":
			token = "bigint"
		case token == "numeric":
			token = "(number | bigint)"
		}
		out.WriteString(name[last:pos[0]])
		out.WriteString(token)
		last = pos[1]
	}
	return out.String() + name[last:]
}

var declarationKey = regexp.MustCompile(`[({\[,;]\s*(readonly\s+)?$`)

func declarationGenerics(params []*syntax.TypeParameter) string {
	if len(params) == 0 {
		return ""
	}
	var list []string
	for _, p := range params {
		name := p.Name.Name
		if p.Const {
			name = "const " + name
		}
		if p.Constraint != nil {
			name += " extends " + declarationType(p.Constraint.Name)
		}
		if p.DefaultType != nil {
			name += " = " + declarationType(p.DefaultType.Name)
		}
		list = append(list, name)
	}
	return "<" + strings.Join(list, ", ") + ">"
}

func (e emitter) declarationAnnotation(annotation *syntax.Identifier, value syntax.Node) string {
	if annotation != nil {
		return declarationType(annotation.Name)
	}
	if inferred := e.analysis.TextualType(value); inferred != "" {
		if inferred == "object" {
			inferred = e.analysis.InlayValueType(value)
		}
		return declarationType(inferred)
	}
	return "unknown"
}

func (e emitter) declarationParameters(params []*syntax.Parameter, receiver *syntax.Identifier) string {
	var args []string
	if receiver != nil {
		args = append(args, "$this: "+declarationType(receiver.Name))
	}
	lastRequired := -1
	for i, p := range params {
		if !p.Optional && !p.Rest && p.DefaultValue == nil {
			lastRequired = i
		}
	}
	for i, p := range params {
		name := fmt.Sprintf("arg%d", i)
		if id, ok := p.Name.(*syntax.Identifier); ok && p.AccessModifier != "private" {
			name = id.Name
		}
		typ := e.declarationAnnotation(p.TypeAnnotation, p.DefaultValue)
		if p.Rest {
			name = "..." + name
			if p.TypeAnnotation == nil {
				typ = "unknown[]"
			}
		}
		if p.Optional || p.DefaultValue != nil {
			if i < lastRequired {
				typ += " | undefined"
			} else {
				name += "?"
			}
		}
		args = append(args, name+": "+typ)
	}
	return "(" + strings.Join(args, ", ") + ")"
}

func (e emitter) declarationSignature(params []*syntax.Parameter, generics []*syntax.TypeParameter, receiver, result *syntax.Identifier, body *syntax.Block, async, noResult bool) string {
	head := declarationGenerics(generics) + e.declarationParameters(params, receiver)
	if noResult {
		return head
	}
	typ := "unknown"
	if result != nil {
		typ = result.Name
	} else if body != nil {
		typ = e.analysis.InferredReturnType(body, async)
		if typ == "" {
			typ = "void"
		}
	}
	if async && !strings.HasPrefix(typ, "Promise<") {
		typ = "Promise<" + typ + ">"
	}
	return head + ": " + declarationType(typ)
}

func (e emitter) declarationMembers(lines []string, members []syntax.Node) []string {
	for _, member := range members {
		prefix := "  "
		var name string
		var optional bool
		var suffix, access, accessor string
		var readonly, static bool
		switch m := member.(type) {
		case *syntax.Field:
			name, optional, readonly, static, access = m.Name.Name, m.Optional, m.Readonly || m.DeclarationKind == "val", m.Static, m.AccessModifier
			suffix = ": " + e.declarationAnnotation(m.TypeAnnotation, m.Initializer)
		case *syntax.InterfaceProperty:
			name, optional, readonly = m.Name.Name, m.Optional, m.DeclarationKind == "val" || m.Readonly
			if strings.HasPrefix(name, "[") {
				name = "[key: " + declarationType(name[1:len(name)-1]) + "]"
			}
			suffix = ": " + declarationType(m.TypeAnnotation.Name)
		case *syntax.Method:
			name, optional, static, access, accessor = m.Name.Name, m.Optional, m.Static, m.AccessModifier, m.Accessor
			if m.Operator != "" {
				name = syntax.OperatorRuntimeName(m.Operator, m.Parameters)
			}
			suffix = e.declarationSignature(m.Parameters, m.TypeParameters, nil, m.ReturnType, m.Body, m.Async || m.Sync, name == "constructor" || accessor == "set")
		case *syntax.InterfaceMethod:
			name, optional, accessor = m.Name.Name, m.Optional, m.Accessor
			if m.CallSignature {
				name = ""
			}
			suffix = e.declarationSignature(m.Parameters, m.TypeParameters, nil, m.ReturnType, nil, false, accessor == "set")
		default:
			continue
		}
		if access == "private" || strings.HasPrefix(name, "#") {
			if name == "constructor" {
				lines = append(lines, "  private constructor();")
			}
			continue
		}
		if access == "protected" {
			prefix += "protected "
		}
		if static {
			prefix += "static "
		}
		if readonly {
			prefix += "readonly "
		}
		if accessor != "" {
			prefix += accessor + " "
		}
		if optional {
			name += "?"
		}
		lines = append(lines, prefix+name+suffix+";")
	}
	return append(lines, "}")
}

// Declarations returns the public TypeScript surface and the ESM export
// clause for the implicit names already used when bundling this module.
func Declarations(program *syntax.Program, result *analysis.Result, source string) (string, string) {
	text := utf16.Encode([]rune(source))
	return declarationOutput(program.Body, result, text, false)
}

func declarationOutput(body []syntax.Node, result *analysis.Result, text []uint16, nested bool) (string, string) {
	e := newEmitter(result, Options{})
	var lines, exports []string
	explicit := make(map[string]bool)
	for _, statement := range body {
		if exp, ok := statement.(*syntax.Export); ok && exp.Specifiers != nil {
			for _, item := range *exp.Specifiers {
				explicit[item.Exported.Name] = true
			}
		}
	}
	hasPrivate := false
	typePrefix := func(name string, statement syntax.Node) string {
		if syntax.FilePrivate(statement) || explicit[name] {
			return ""
		}
		return "export "
	}
	for _, statement := range body {
		prefix := "export declare "
		if syntax.FilePrivate(statement) {
			hasPrivate = true
			prefix = "declare "
		}
		if nested {
			if _, ok := statement.(*syntax.Export); !ok {
				continue
			}
			prefix = "export "
		}
		decl := statement
		var from *syntax.Literal
		var path string
		var clause bool
		switch node := statement.(type) {
		case *syntax.Export:
			if node.Default {
				prefix = "export default "
			}
			if node.Declaration == nil {
				clause, from, path = true, node.From, node.Path()
			} else {
				decl = node.Declaration
			}
		case *syntax.Import:
			if !node.TypeOnly {
				// Reuse overload and extension names from JS and restore erased type bindings.
				if code := e.importCode(node, false, true); code != "" {
					lines = append(lines, code)
				}
				var types []string
				for _, item := range node.Specifiers {
					if item.TypeOnly {
						name := item.Imported.Name
						if item.Local != nil {
							name += " as " + item.Local.Name
						}
						types = append(types, name)
					}
				}
				if len(types) > 0 {
					lines = append(lines, "import type { "+strings.Join(types, ", ")+" } from "+quoted(rewriteImportPath(node.Path(), true))+";")
				}
				continue
			}
			clause, from, path = true, node.From, node.Path()
		default:
			for _, name := range e.runtimeExportNames(statement, false) {
				if explicit[name] {
					prefix = "declare "
					continue
				}
				if local := annotatedName(statement, name); local != name {
					name = local + " as " + name
				}
				exports = append(exports, name)
			}
		}
		if clause {
			span := statement.Location()
			end := span.End.Offset
			if from != nil {
				end = from.Location().Start.Offset
			}
			code := strings.TrimSuffix(strings.TrimSpace(string(utf16.Decode(text[span.Start.Offset:end]))), ";")
			if from != nil {
				code += " " + quoted(rewriteImportPath(path, true))
			}
			lines = append(lines, code+";")
			continue
		}
		switch n := decl.(type) {
		case *syntax.Expression:
			if prefix == "export default " {
				if id, ok := n.Expression.(*syntax.Identifier); ok {
					lines = append(lines, "export default "+id.Name+";")
				} else {
					lines = append(lines, "declare const _default: "+e.declarationAnnotation(nil, n.Expression)+";", "export default _default;")
				}
			}
		case *syntax.TypeAlias:
			lines = append(lines, typePrefix(n.Name.Name, statement)+"type "+n.Name.Name+declarationGenerics(n.TypeParameters)+" = "+declarationType(n.TargetType.Name)+";")
		case *syntax.Interface:
			head := typePrefix(n.Name.Name, statement) + "interface " + n.Name.Name + declarationGenerics(n.TypeParameters)
			if len(n.ExtendsTypes) != 0 {
				var parents []string
				for _, base := range n.ExtendsTypes {
					parents = append(parents, declarationType(base.Name))
				}
				head += " extends " + strings.Join(parents, ", ")
			}
			lines = e.declarationMembers(append(lines, head+" {"), n.Members)
		case *syntax.Class:
			if n.Declared {
				continue
			}
			if n.Abstract {
				prefix += "abstract "
			}
			head := prefix + "class " + n.Name.Name + declarationGenerics(n.TypeParameters)
			if n.ExtendsType != nil {
				head += " extends " + declarationType(n.ExtendsType.Name)
			}
			lines = append(lines, head+" {")
			if len(n.PrimaryParameters) > 0 {
				params := make([]*syntax.Parameter, len(n.PrimaryParameters))
				for i, p := range n.PrimaryParameters {
					params[i] = &syntax.Parameter{
						Name: p.Name, TypeAnnotation: p.TypeAnnotation, DefaultValue: p.DefaultValue, AccessModifier: p.AccessModifier,
					}
				}
				lines = append(lines, "  constructor"+e.declarationParameters(params, nil)+";")
				for _, p := range n.PrimaryParameters {
					if p.AccessModifier == "private" {
						continue
					}
					name := p.Name.Name
					if p.Readonly || p.DeclarationKind == "val" {
						name = "readonly " + name
					}
					if p.AccessModifier == "protected" {
						name = "protected " + name
					}
					lines = append(lines, "  "+name+": "+e.declarationAnnotation(p.TypeAnnotation, p.DefaultValue)+";")
				}
			}
			lines = e.declarationMembers(lines, n.Members)
		case *syntax.Function:
			if n.Declared || n.MissingBody {
				continue
			}
			name := n.RuntimeName()
			resultType := n.ReturnType
			if overload := result.OverloadedFunctions[n]; overload != "" {
				name = overload
			} else if binding := result.Bindings[n.Name]; resultType == nil && binding != nil && binding.Type != "" {
				resultType = &syntax.Identifier{Name: binding.Type}
			}
			lines = append(lines, prefix+"function "+name+e.declarationSignature(n.Parameters, n.TypeParameters, n.ReceiverType, resultType, n.Body, n.Async || n.Sync, false)+";")
		case *syntax.Variable:
			if n.Declared {
				continue
			}
			for _, item := range n.Declarators() {
				name, ok := item.Name.(*syntax.Identifier)
				if !ok || item.Delegate != nil {
					continue
				}
				typ := e.declarationAnnotation(item.TypeAnnotation, item.Initializer)
				if n.ReceiverType != nil {
					args := declarationGenerics(n.TypeParameters) + "($this: " + declarationType(n.ReceiverType.Name)
					lines = append(lines, prefix+"function "+n.GetterRuntimeName()+args+"): "+typ+";")
					for _, accessor := range n.Accessors {
						if accessor.Accessor == "set" {
							lines = append(lines, prefix+"function "+n.SetterRuntimeName()+args+", newValue: "+typ+"): void;")
						}
					}
				} else {
					kind := "const "
					if n.DeclarationKind == "var" || n.DeclarationKind == "let" {
						kind = "let "
					}
					lines = append(lines, prefix+kind+name.Name+": "+typ+";")
				}
			}
		case *syntax.Namespace:
			if n.Declared || len(n.Names) == 0 {
				continue
			}
			var names []string
			for _, id := range n.Names {
				names = append(names, id.Name)
			}
			lines = append(lines, prefix+"namespace "+strings.Join(names, ".")+" {")
			child, _ := declarationOutput(n.Body.Body, result, text, true)
			for _, line := range strings.Split(child, "\n") {
				if line != "" {
					lines = append(lines, "  "+line)
				}
			}
			lines = append(lines, "}")
		case *syntax.Enum:
			if n.Declared {
				continue
			}
			var entries []string
			for _, m := range n.Members {
				entry := m.Name.Name
				if m.Initializer != nil {
					span := m.Initializer.Location()
					entry += " = " + string(utf16.Decode(text[span.Start.Offset:span.End.Offset]))
				}
				entries = append(entries, entry)
			}
			lines = append(lines, prefix+"enum "+n.Name.Name+" { "+strings.Join(entries, ", ")+" }")
		}
	}
	if (len(lines) == 0 || hasPrivate) && !nested {
		lines = append(lines, "export {};")
	}
	clause := ""
	if len(exports) > 0 {
		clause = "export { " + strings.Join(exports, ", ") + " };"
	}
	return strings.Join(lines, "\n") + "\n", clause
}
