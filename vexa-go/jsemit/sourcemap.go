package jsemit

import "strings"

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
	return Stringify(sourceMap{3, output, []string{input}, []string{source}, []string{}, mappings.String()})
}
