package editor

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

var interfaceMemberMissing = regexp.MustCompile(`^Class '([^']+)' incorrectly implements interface '([^']+)'\. Property '([^']+)' is missing$`)
var interfaceMemberIncompatible = regexp.MustCompile(`^Class '([^']+)' incorrectly implements interface '([^']+)'\. Property '([^']+)' is of type '(.+)' but expected '(.+)'$`)

func interfaceDiagnostic(diagnostic ActionDiagnostic) (analysis.InterfaceContractDiagnostic, bool) {
	var data analysis.InterfaceContractDiagnostic
	if diagnostic.Source != "vexa-sema" {
		return data, false
	}
	switch diagnostic.Code {
	case "MYL2010", "MYL2011":
		if json.Unmarshal(diagnostic.Data, &data) == nil && data.ClassName != "" && data.InterfaceName != "" && data.MemberName != "" {
			if diagnostic.Code == "MYL2010" || data.ExpectedType != "" {
				return data, true
			}
		}
	}
	if match := interfaceMemberMissing.FindStringSubmatch(diagnostic.Message); match != nil {
		return analysis.InterfaceContractDiagnostic{ClassName: match[1], InterfaceName: match[2], MemberName: match[3]}, true
	}
	if match := interfaceMemberIncompatible.FindStringSubmatch(diagnostic.Message); match != nil {
		return analysis.InterfaceContractDiagnostic{ClassName: match[1], InterfaceName: match[2], MemberName: match[3], ActualType: match[4], ExpectedType: match[5]}, true
	}
	return data, false
}

func (d *Document) InterfaceMemberActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Analysis == nil || len(diagnostics) == 0 {
		return nil
	}
	var actions []CodeAction
	var classes map[string]*syntax.Class
	seen := make(map[string]bool)
	for _, diagnostic := range diagnostics {
		data, valid := interfaceDiagnostic(diagnostic)
		if !valid {
			continue
		}
		if classes == nil {
			classes = d.classDeclarations()
		}
		class := classes[data.ClassName]
		if class == nil {
			continue
		}
		var action CodeAction
		if data.ExpectedType == "" {
			signature, known := d.Analysis.InterfaceMember(class, data)
			if !known {
				continue
			}
			path, _ := FilePath(d.URI)
			keyword := project.FunctionDeclaration(filepath.Dir(path))
			action = d.implementMissingMember(class, data.MemberName, signature, utf16.Encode([]rune(d.Source)), keyword)
		} else {
			var available bool
			action, available = d.fixInterfaceMethod(class, data)
			if !available {
				continue
			}
		}
		if !seen[action.Title] {
			actions = append(actions, action)
			seen[action.Title] = true
		}
	}
	return actions
}

func (d *Document) fixInterfaceMethod(class *syntax.Class, data analysis.InterfaceContractDiagnostic) (CodeAction, bool) {
	typeRef := strings.TrimSpace(data.ExpectedType)
	arrow := strings.LastIndex(typeRef, ") => ")
	if !strings.HasPrefix(typeRef, "(") || arrow < 1 {
		return CodeAction{}, false
	}
	for _, candidate := range class.Members {
		if method, ok := candidate.(*syntax.Method); ok && method.Name.Name == data.MemberName && method.Body != nil && !method.MissingBody {
			header := lexer.Range{Start: method.Name.Range.End, End: method.Body.Range.Start}
			if _, prior, found := d.Program.BoundaryTokens(header); found && prior.Value.String() == "=>" {
				header.End = prior.Range.Start
			}
			change := FromSourceRange(header)
			title := fmt.Sprintf("Fix signature of '%s' to match interface '%s'", data.MemberName, data.InterfaceName)
			return d.quickFix(title, Edit{change, typeRef[:arrow+1] + ": " + typeRef[arrow+5:] + " "}), true
		}
	}
	return CodeAction{}, false
}
