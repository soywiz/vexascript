package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func parameterTypeEdit(source []uint16, parameter *syntax.Parameter, annotation string) Edit {
	if parameter.TypeAnnotation != nil {
		return Edit{LSPRange(parameter.TypeAnnotation), annotation}
	}
	end := parameter.Name.Location().End.Offset
	if parameter.Optional && end < len(source) && source[end] == '?' {
		end++
	}
	return Edit{sourceOffsetRange(source, end, end), ": " + annotation}
}
