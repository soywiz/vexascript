package jsemit

import (
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type emittedStatement struct {
	statement syntax.Node
	emitted   string
}

// Reserve the slot before emitting nested statements to keep source order.
func (e emitter) reserveStatement(node syntax.Node) int {
	if e.blockStatements == nil {
		return -1
	}
	index := len(*e.blockStatements)
	*e.blockStatements = append(*e.blockStatements, emittedStatement{statement: node})
	return index
}

func (e emitter) recordStatement(index int, code string) {
	if index >= 0 {
		(*e.blockStatements)[index].emitted = code
	}
}

func (e emitter) mappedStatement(node syntax.Node) string {
	slot := e.reserveStatement(node)
	code := e.statement(node)
	e.recordStatement(slot, code)
	return code
}

func mapStatement(lines []int, statement syntax.Node) {
	source := statement.Location()
	for i := range lines {
		lines[i] = min(source.Start.Line+i, source.End.Line)
	}
	if len(lines) > 1 {
		lines[len(lines)-1] = source.End.Line
	}
}

func appendSourceLines(lines []int, statement syntax.Node, code string, children []emittedStatement) []int {
	line := len(lines)
	lines = append(lines, make([]int, 1+strings.Count(code, "\n"))...)
	mapStatement(lines[line:], statement)
	if len(children) == 0 {
		return lines
	}
	code = "\n" + code + "\n"
	line--
	// Match complete block children in emission order, including repeated statements.
	for _, child := range children {
		if child.emitted == "" {
			continue
		}
		index := strings.Index(code, "\n"+child.emitted+"\n")
		if index < 0 {
			continue
		}
		line += strings.Count(code[:index+1], "\n")
		code = code[index+1:]
		mapStatement(lines[line:line+1+strings.Count(child.emitted, "\n")], child.statement)
	}
	return lines
}

type sourceMap struct {
	Version        int      `json:"version"`
	File           string   `json:"file"`
	Sources        []string `json:"sources"`
	SourcesContent []string `json:"sourcesContent"`
	Names          []string `json:"names"`
	Mappings       string   `json:"mappings"`
}

const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

func appendVLQ(output *strings.Builder, value int) {
	unsigned := value * 2
	if value < 0 {
		unsigned = -unsigned + 1
	}
	for unsigned >= 32 {
		output.WriteByte(digits[32+(unsigned&31)])
		unsigned >>= 5
	}
	output.WriteByte(digits[unsigned])
}

type sourceMapSection struct {
	path, source string
	lines        []int
	offset       int
}

func (o Output) SourceMap(input, output, source string) ([]byte, error) {
	return encodeSourceMap(output, []sourceMapSection{{input, source, o.SourceLines, 0}}, false)
}

// Offsets count complete generated lines. A one-field segment stops the
// previous source from spilling into the bundle runtime and module wrappers.
func encodeSourceMap(output string, sections []sourceMapSection, bundle bool) ([]byte, error) {
	var mappings strings.Builder
	generated, previousSource, previousLine := 0, 0, 0
	sources, contents := []string{}, []string{}
	for index, section := range sections {
		path, err := filepath.Rel(filepath.Dir(output), section.path)
		if err != nil {
			path = section.path // Source and output may be on different volumes.
		}
		sources = append(sources, filepath.ToSlash(path))
		contents = append(contents, section.source)
		for i, line := range section.lines {
			if line < 0 {
				continue
			}
			delta := section.offset + i - generated
			if delta > 1 && mappings.Len() > 0 {
				mappings.WriteString(";A")
				delta--
			}
			mappings.WriteString(strings.Repeat(";", delta))
			mappings.WriteByte('A')
			appendVLQ(&mappings, index-previousSource)
			appendVLQ(&mappings, line-previousLine)
			mappings.WriteByte('A')
			previousSource, previousLine, generated = index, line, section.offset+i
		}
	}
	if mappings.Len() > 0 && bundle {
		mappings.WriteString(";A;")
	}
	return Stringify(sourceMap{3, filepath.Base(output), sources, contents, []string{}, mappings.String()})
}
