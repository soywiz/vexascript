package editor

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

const (
	callArityMismatch = "arity"
	callExtraArgument = "extra"
	callTypeMismatch  = "type"
)

func callDiagnosticKind(diagnostic ActionDiagnostic) string {
	if diagnostic.Source != "vexa-sema" {
		return ""
	}
	switch diagnostic.Code {
	case "MYL2005", "MYL2006":
		return callArityMismatch
	case "MYL2007":
		return callExtraArgument
	case "MYL2008":
		return callTypeMismatch
	}
	switch {
	case strings.HasPrefix(diagnostic.Message, "Expected at least "), strings.HasPrefix(diagnostic.Message, "Expected at most "):
		return callArityMismatch
	case strings.HasPrefix(diagnostic.Message, "Unexpected argument"):
		return callExtraArgument
	case strings.HasPrefix(diagnostic.Message, "Argument ") && strings.Contains(diagnostic.Message, " is not assignable to parameter "):
		return callTypeMismatch
	}
	return ""
}

func (d *Document) CallActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Analysis == nil || len(diagnostics) == 0 {
		return nil
	}
	source := utf16.Encode([]rune(d.Source))
	actions := d.missingJSXPropActions(diagnostics)
	signatures := make(map[*syntax.Call]bool)
	seen := make(map[string]bool)
	add := func(action CodeAction) {
		key, _ := json.Marshal(action)
		if !seen[string(key)] {
			actions = append(actions, action)
			seen[string(key)] = true
		}
	}
	for _, diagnostic := range diagnostics {
		kind := callDiagnosticKind(diagnostic)
		if kind == "" {
			continue
		}
		call, argumentIndex, function := d.callActionTarget(diagnostic.Range.Start)
		if function == nil {
			continue
		}
		if !signatures[call] {
			signatures[call] = true
			edits := d.signatureMatchingCall(source, function, call)
			if len(edits) > 0 {
				action := d.quickFix("Change signature of '"+function.Name.Name+"' to match this call", edits...)
				action.Kind = "refactor.rewrite"
				add(action)
			}
		}
		switch kind {
		case callExtraArgument:
			if edit, ok := d.extraParametersEdit(function, call, false); ok {
				add(d.quickFix("Add missing parameters to '"+function.Name.Name+"'", edit))
			}
		case callTypeMismatch:
			if argumentIndex >= len(function.Parameters) {
				continue
			}
			parameter := function.Parameters[argumentIndex]
			annotation := d.callTypeAnnotation(call.Args[argumentIndex])
			if annotation == "" || parameter.TypeAnnotation != nil && annotation == parameter.TypeAnnotation.Name ||
				parameter.TypeAnnotation == nil && parameter.Optional {
				continue
			}
			name := string(utf16.Decode(source[parameter.Name.Location().Start.Offset:parameter.Name.Location().End.Offset]))
			add(d.quickFix(fmt.Sprintf("Change parameter '%s' type to '%s'", name, annotation), parameterTypeEdit(source, parameter, annotation)))
		}
	}
	return actions
}

func (d *Document) callActionTarget(position Position) (*syntax.Call, int, *syntax.Function) {
	var selected *syntax.Call
	var argumentIndex, bestSize int
	for _, call := range d.Analysis.Calls {
		for index, argument := range call.Args {
			location := LSPRange(argument)
			if size := rangeSize(location); location.contains(position) && (selected == nil || size < bestSize) {
				selected, argumentIndex, bestSize = call, index, size
			}
		}
	}
	if selected == nil {
		return nil, 0, nil
	}
	if name, ok := selected.Callee.(*syntax.Identifier); ok {
		if binding := d.Analysis.Bindings[name]; binding != nil {
			if function, ok := binding.Declaration.(*syntax.Function); ok {
				return selected, argumentIndex, function
			}
		}
	}
	return nil, 0, nil
}

func (d *Document) callTypeAnnotation(argument syntax.Node) string {
	typeName := d.Analysis.Types[argument]
	switch typeName {
	case "", "any", "unknown", "void", "never", "undefined", "null", "object", "symbol":
		return ""
	}
	first, _ := utf8.DecodeRuneInString(typeName)
	if !unicode.IsLetter(first) && first != '_' && first != '$' {
		return ""
	}
	if strings.Contains(typeName, " | ") || strings.Contains(typeName, " => ") || strings.Contains(typeName, " & ") {
		return ""
	}
	return typeName
}

func insertionAt(position lexer.Position, text string) Edit {
	point := Position{position.Line, position.Column}
	return Edit{Range{point, point}, text}
}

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

func (d *Document) signatureMatchingCall(source []uint16, function *syntax.Function, call *syntax.Call) []Edit {
	var edits []Edit
	for index, parameter := range function.Parameters {
		if index < len(call.Args) {
			if annotation := d.callTypeAnnotation(call.Args[index]); annotation != "" &&
				(parameter.TypeAnnotation == nil || parameter.TypeAnnotation.Name != annotation) {
				edits = append(edits, parameterTypeEdit(source, parameter, annotation))
			}
		} else if !parameter.Optional && parameter.DefaultValue == nil {
			edits = append(edits, insertionAt(parameter.Name.Location().End, "?"))
		}
	}
	if edit, ok := d.extraParametersEdit(function, call, true); ok {
		edits = append(edits, edit)
	}
	return edits
}

func (d *Document) extraParametersEdit(function *syntax.Function, call *syntax.Call, optional bool) (Edit, bool) {
	count := len(function.Parameters)
	if count >= len(call.Args) || function.Body == nil {
		return Edit{}, false
	}
	close, ok := d.Program.ParameterClose(function.Name.Range.End, function.Body.Range.Start)
	if !ok {
		return Edit{}, false
	}
	used := make(map[string]bool)
	for _, parameter := range function.Parameters {
		for _, name := range syntax.BindingIdentifiers(parameter.Name) {
			used[name.Name] = true
		}
	}
	parts := make([]string, 0, len(call.Args)-count)
	for index, argument := range call.Args[count:] {
		base := fmt.Sprintf("arg%d", count+index+1)
		if identifier, ok := argument.(*syntax.Identifier); ok {
			base = identifier.Name
		}
		name := base
		for suffix := 2; used[name]; suffix++ {
			name = fmt.Sprintf("%s%d", base, suffix)
		}
		used[name] = true
		if optional {
			name += "?"
		}
		if annotation := d.callTypeAnnotation(argument); annotation != "" {
			name += ": " + annotation
		}
		parts = append(parts, name)
	}
	text := strings.Join(parts, ", ")
	if count > 0 {
		text = ", " + text
	}
	return insertionAt(close.Range.Start, text), true
}
