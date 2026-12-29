// Package jsmodule rewrites JavaScript module syntax for the shared bundle runtime.
package jsmodule

import (
	"fmt"
	"slices"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type Module struct {
	Code         string
	Exports      []string
	Dependencies []string
}

type replacement struct {
	start, end int
	text       string
}

type binding struct {
	source, target string
}

type rewriter struct {
	tokens       []lexer.Token
	replacements []replacement
	trailing     []binding
	hoisted      []binding
	module       Module
	nextName     int
}

func Rewrite(source string) (Module, error) {
	tokens, err := lexer.Tokenize(source, lexer.Options{TypeScript: true})
	if err != nil {
		return Module{}, err
	}
	r := rewriter{tokens: tokens}
	for index, token := range tokens {
		if token.Kind != lexer.Identifier || r.is(index-1, ".") {
			continue
		}
		switch token.Value.String() {
		case "import", "require":
			if r.is(index+1, "(") {
				if path := r.token(index + 2); path.Kind == lexer.String && r.is(index+3, ")") {
					specifier := path.Value.String()
					r.addDependency(specifier)
					if token.Value.String() == "import" {
						r.replace(index, index+3, "__vexaImport("+quote(specifier)+")")
					}
				}
			} else if token.Value.String() == "import" && !r.is(index+1, ".") {
				r.staticImport(index)
			}
		case "export":
			r.export(index)
		}
	}

	encoded := utf16.Encode([]rune(source))
	var out strings.Builder
	if len(r.module.Exports) > 0 {
		out.WriteString("exports.__esModule = true;\n")
	}
	for _, export := range r.hoisted {
		fmt.Fprintf(&out, "exports.%s = %s;\n", export.target, export.source)
	}
	slices.SortStableFunc(r.replacements, func(a, b replacement) int { return a.start - b.start })
	cursor := 0
	for _, replacement := range r.replacements {
		if replacement.start < cursor {
			continue
		}
		out.WriteString(string(utf16.Decode(encoded[cursor:replacement.start])))
		out.WriteString(replacement.text)
		cursor = replacement.end
	}
	out.WriteString(string(utf16.Decode(encoded[cursor:])))
	for _, export := range r.trailing {
		fmt.Fprintf(&out, "\nexports.%s = %s;", export.target, export.source)
	}
	r.module.Code = out.String()
	return r.module, nil
}

func (r *rewriter) token(index int) lexer.Token {
	if index < 0 || index >= len(r.tokens) {
		return lexer.Token{Kind: lexer.EndOfFile}
	}
	return r.tokens[index]
}

func (r *rewriter) is(index int, text string) bool {
	token := r.token(index)
	return (token.Kind == lexer.Identifier || token.Kind == lexer.Symbol) && token.Value.String() == text
}

func (r *rewriter) find(text string, first, last int) int {
	for index := first; index <= last; index++ {
		if r.is(index, text) {
			return index
		}
	}
	return -1
}

func (r *rewriter) replace(first, last int, value string) {
	r.replacements = append(r.replacements, replacement{
		r.tokens[first].Range.Start.Offset, r.tokens[last].Range.End.Offset, value,
	})
}

func (r *rewriter) addDependency(specifier string) {
	if !slices.Contains(r.module.Dependencies, specifier) {
		r.module.Dependencies = append(r.module.Dependencies, specifier)
	}
}

func (r *rewriter) addExport(name string) {
	if !slices.Contains(r.module.Exports, name) {
		r.module.Exports = append(r.module.Exports, name)
	}
}

func (r *rewriter) bindings(open, close int) []binding {
	var bindings []binding
	for index := open + 1; index < close; index++ {
		if r.is(index, ",") {
			continue
		}
		source := r.token(index).Value.String()
		target := source
		if r.is(index+1, "as") && index+2 < close {
			target = r.token(index + 2).Value.String()
			index += 2
		}
		bindings = append(bindings, binding{source, target})
	}
	return bindings
}

func (r *rewriter) staticImport(index int) {
	sourceIndex := index + 1
	named, endNamed := -1, -1
	if r.token(sourceIndex).Kind != lexer.String {
		for ; sourceIndex < len(r.tokens)-1; sourceIndex++ {
			if r.is(sourceIndex, "{") {
				named = sourceIndex
			} else if r.is(sourceIndex, "}") {
				endNamed = sourceIndex
			} else if r.is(sourceIndex, ";") || r.is(sourceIndex, "export") || r.is(sourceIndex, "(") {
				return
			}
			if r.is(sourceIndex, "from") && r.token(sourceIndex+1).Kind == lexer.String &&
				(named < 0 || endNamed > named) {
				sourceIndex++
				break
			}
		}
	}
	source := r.token(sourceIndex)
	if source.Kind != lexer.String {
		return
	}
	path := source.Value.String()
	r.addDependency(path)
	ref := "require(" + quote(path) + ")"
	end := r.importEnd(sourceIndex)
	if sourceIndex == index+1 {
		r.nextName++
		r.replace(index, end, ref+";")
		return
	}

	var statements []string
	where := ref
	if defaultName := r.token(index + 1); defaultName.Kind == lexer.Identifier {
		where = r.temporary("import")
		statements = append(statements, "const "+where+" = "+ref+";")
		statements = append(statements, fmt.Sprintf("const %s = %s && %s.__esModule ? %s.default : %s;",
			defaultName.Value.String(), where, where, where, where))
	} else {
		r.nextName++
	}
	if named >= 0 && endNamed > named {
		var properties []string
		for _, binding := range r.bindings(named, endNamed) {
			property := binding.source
			if binding.source != binding.target {
				property += ": " + binding.target
			}
			properties = append(properties, property)
		}
		statements = append(statements, "const { "+strings.Join(properties, ", ")+" } = "+where+";")
	} else if star := r.find("*", index+1, sourceIndex-2); star >= 0 && r.is(star+1, "as") {
		statements = append(statements, "const "+r.token(star+2).Value.String()+" = "+ref+";")
	}
	r.replace(index, end, strings.Join(statements, "\n"))
}

func (r *rewriter) importEnd(sourceIndex int) int {
	end := sourceIndex
	if (r.is(end+1, "with") || r.is(end+1, "assert")) && r.is(end+2, "{") {
		if close := r.find("}", end+3, len(r.tokens)-1); close >= 0 {
			end = close
		}
	}
	if r.is(end+1, ";") {
		end++
	}
	return end
}

func (r *rewriter) temporary(kind string) string {
	name := fmt.Sprintf("__vexa_%s_%d", kind, r.nextName)
	r.nextName++
	return name
}

func (r *rewriter) export(index int) {
	switch {
	case r.is(index+1, "{"):
		r.namedExport(index)
	case r.is(index+1, "*"):
		if from := r.find("from", index+2, min(index+4, len(r.tokens)-2)); from >= 0 && r.token(from+1).Kind == lexer.String {
			path := r.token(from + 1).Value.String()
			r.addDependency(path)
			load := "require(" + quote(path) + ")"
			text := "Object.assign(exports, " + load + ");"
			if r.is(index+2, "as") {
				name := r.token(index + 3).Value.String()
				r.addExport(name)
				text = "exports." + name + " = " + load + ";"
			}
			r.replace(index, r.importEnd(from+1), text)
		}
	case r.is(index+1, "default"):
		r.addExport("default")
		name, function := r.declarationName(index + 2)
		if name == "" || name == "extends" {
			r.replace(index, index+1, "exports.default =")
			return
		}
		r.replace(index, index+1, "")
		r.trailing = append(r.trailing, binding{name, "default"})
		if function {
			r.hoisted = append(r.hoisted, binding{name, "default"})
		}
	default:
		name, function := r.declarationName(index + 1)
		if name == "" {
			return
		}
		r.replace(index, index, "")
		r.addExport(name)
		r.trailing = append(r.trailing, binding{name, name})
		if function {
			r.hoisted = append(r.hoisted, binding{name, name})
		}
	}
}

func (r *rewriter) declarationName(index int) (string, bool) {
	if r.is(index, "async") {
		index++
	}
	function := r.is(index, "function")
	if !function && !r.is(index, "class") && !r.is(index, "const") && !r.is(index, "let") && !r.is(index, "var") {
		return "", false
	}
	index++
	if function && r.is(index, "*") {
		index++
	}
	if identifier := r.token(index); identifier.Kind == lexer.Identifier {
		return identifier.Value.String(), function
	}
	return "", function
}

func (r *rewriter) namedExport(index int) {
	close := r.find("}", index+2, len(r.tokens)-1)
	if close < 0 {
		return
	}
	end := r.importEnd(close)
	temporary := r.temporary("reexport")
	var statements []string
	reexports := r.is(close+1, "from") && r.token(close+2).Kind == lexer.String
	if reexports {
		path := r.token(close + 2).Value.String()
		r.addDependency(path)
		statements = append(statements, "const "+temporary+" = require("+quote(path)+");")
		end = r.importEnd(close + 2)
	}
	for _, binding := range r.bindings(index+1, close) {
		source := binding.source
		if reexports {
			source = temporary + "." + source
		}
		r.addExport(binding.target)
		statements = append(statements, "exports."+binding.target+" = "+source+";")
	}
	r.replace(index, end, strings.Join(statements, "\n"))
}

func quote(value string) string {
	text, _ := lexer.Text(utf16.Encode([]rune(value))).MarshalJSON()
	return string(text)
}
