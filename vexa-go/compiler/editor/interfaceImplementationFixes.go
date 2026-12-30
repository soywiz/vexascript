package editor

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var interfaceMemberMissing = regexp.MustCompile(`^Class '([^']+)' incorrectly implements interface '([^']+)'\. Property '([^']+)' is missing$`)
var interfaceMemberIncompatible = regexp.MustCompile(`^Class '([^']+)' incorrectly implements interface '([^']+)'\. Property '([^']+)' is of type '(.+)' but expected '(.+)'$`)

func interfaceDiagnostic(diagnostic ActionDiagnostic) (analysis.InterfaceContractDiagnostic, bool) {
	var data analysis.InterfaceContractDiagnostic
	if diagnostic.Source != "vexa-sema" {
		return data, false
	}
	switch diagnostic.Code {
	case analysis.CodeImplementsMissingMember, analysis.CodeImplementsIncompatibleMember:
		if json.Unmarshal(diagnostic.Data, &data) == nil && data.ClassName != "" && data.InterfaceName != "" && data.MemberName != "" {
			if diagnostic.Code == analysis.CodeImplementsMissingMember || data.ExpectedType != "" {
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

var abstractSignatureMismatch = regexp.MustCompile(`^Class '([^']+)' does not correctly implement abstract member '([^']+)' from class '([^']+)'. Expected signature '(.+)'$`)

type baseSignatureDiagnostic struct {
	analysis.AbstractMemberDiagnostic
	ExpectedType string `json:"expectedType"`
}

func baseClassSignature(diagnostic ActionDiagnostic) (baseSignatureDiagnostic, bool) {
	var data baseSignatureDiagnostic
	if diagnostic.Source != "vexa-sema" {
		return data, false
	}
	if (diagnostic.Code == analysis.CodeOverrideIncompatibleMember || diagnostic.Code == analysis.CodeAbstractMemberSignatureMismatch) &&
		json.Unmarshal(diagnostic.Data, &data) == nil &&
		data.ClassName != "" && data.BaseClassName != "" && data.MemberName != "" && data.ExpectedType != "" {
		return data, true
	}
	if match := abstractSignatureMismatch.FindStringSubmatch(diagnostic.Message); match != nil {
		return baseSignatureDiagnostic{
			AbstractMemberDiagnostic: analysis.AbstractMemberDiagnostic{ClassName: match[1], MemberName: match[2], BaseClassName: match[3]},
			ExpectedType:             match[4],
		}, true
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
		data, isInterface := interfaceDiagnostic(diagnostic)
		base, isBase := baseClassSignature(diagnostic)
		if !isInterface && !isBase {
			continue
		}
		if classes == nil {
			classes = d.classDeclarations()
		}
		var action CodeAction
		var available bool
		switch {
		case isBase:
			action, available = d.fixMemberSignature(classes[base.ClassName], base.MemberName, base.ExpectedType, "base class", base.BaseClassName)
		case data.ExpectedType != "":
			action, available = d.fixMemberSignature(classes[data.ClassName], data.MemberName, data.ExpectedType, "interface", data.InterfaceName)
		default:
			class := classes[data.ClassName]
			if class == nil {
				continue
			}
			signature, known := d.Analysis.InterfaceMember(class, data)
			if !known {
				continue
			}
			path, _ := FilePath(d.URI)
			keyword := project.FunctionDeclaration(filepath.Dir(path))
			action = d.implementMissingMember(class, data.MemberName, signature, utf16.Encode([]rune(d.Source)), keyword)
			available = true
		}
		if !available {
			continue
		}
		if !seen[action.Title] {
			actions = append(actions, action)
			seen[action.Title] = true
		}
	}
	return actions
}

func (d *Document) fixMemberSignature(class *syntax.Class, member, expected, ownerKind, owner string) (CodeAction, bool) {
	typeRef := strings.TrimSpace(expected)
	arrow := strings.LastIndex(typeRef, ") => ")
	if class == nil || !strings.HasPrefix(typeRef, "(") || arrow < 1 {
		return CodeAction{}, false
	}
	for _, candidate := range class.Members {
		if method, ok := candidate.(*syntax.Method); ok && method.Name.Name == member && method.Body != nil && !method.MissingBody {
			header := lexer.Range{Start: method.Name.Range.End, End: method.Body.Range.Start}
			if _, prior, found := d.Program.BoundaryTokens(header); found && prior.Value.String() == "=>" {
				header.End = prior.Range.Start
			}
			change := FromSourceRange(header)
			title := fmt.Sprintf("Fix signature of '%s' to match %s '%s'", member, ownerKind, owner)
			return d.quickFix(title, Edit{change, typeRef[:arrow+1] + ": " + typeRef[arrow+5:] + " "}), true
		}
	}
	return CodeAction{}, false
}
