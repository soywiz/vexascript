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

func (o Output) SourceMap(input, output, source string) ([]byte, error) {
	var mappings strings.Builder
	previous := 0
	for i, line := range o.SourceLines {
		if i > 0 {
			mappings.WriteByte(';')
		}
		mappings.WriteString("AA")
		appendVLQ(&mappings, line-previous)
		mappings.WriteByte('A')
		previous = line
	}
	path, err := filepath.Rel(filepath.Dir(output), input)
	if err != nil {
		path = input // Source and output may be on different volumes.
	}
	return Stringify(sourceMap{3, filepath.Base(output), []string{filepath.ToSlash(path)}, []string{source}, []string{}, mappings.String()})
}
