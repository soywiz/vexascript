package editor

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var missingAbstractMember = regexp.MustCompile(`^Non-abstract class '([^']+)' does not implement inherited abstract member '([^']+)' from class '([^']+)'$`)

func abstractMemberDiagnostic(diagnostic ActionDiagnostic) (analysis.AbstractMemberDiagnostic, bool) {
	var data analysis.AbstractMemberDiagnostic
	if diagnostic.Source != "vexa-sema" {
		return data, false
	}
	if diagnostic.Code == analysis.CodeAbstractMemberNotImplemented && json.Unmarshal(diagnostic.Data, &data) == nil &&
		data.ClassName != "" && data.BaseClassName != "" && data.MemberName != "" {
		return data, true
	}
	if names := missingAbstractMember.FindStringSubmatch(diagnostic.Message); names != nil {
		return analysis.AbstractMemberDiagnostic{ClassName: names[1], BaseClassName: names[3], MemberName: names[2]}, true
	}
	return data, false
}

func (d *Document) AbstractMemberActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Analysis == nil {
		return nil
	}
	var missing []analysis.AbstractMemberDiagnostic
	for _, diagnostic := range diagnostics {
		if member, valid := abstractMemberDiagnostic(diagnostic); valid {
			missing = append(missing, member)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	classes := d.classDeclarations()
	path, _ := FilePath(d.URI)
	keyword := project.FunctionDeclaration(filepath.Dir(path))
	source := utf16.Encode([]rune(d.Source))
	var actions []CodeAction
	seen := make(map[[2]string]bool)
	for _, member := range missing {
		key := [2]string{member.ClassName, member.MemberName}
		if seen[key] {
			continue
		}
		if class := classes[member.ClassName]; class != nil {
			if action, ok := d.implementAbstractMember(class, member, source, keyword); ok {
				actions = append(actions, action)
				seen[key] = true
			}
		}
	}
	return actions
}

func (d *Document) implementAbstractMember(class *syntax.Class, member analysis.AbstractMemberDiagnostic, source []uint16, keyword string) (CodeAction, bool) {
	signature, ok := d.Analysis.AbstractMember(class, member)
	if !ok {
		return CodeAction{}, false
	}
	return d.implementMissingMember(class, member.MemberName, signature, source, keyword), true
}

func (d *Document) classDeclarations() map[string]*syntax.Class {
	classes := make(map[string]*syntax.Class)
	for _, node := range d.Program.Body {
		if exported, ok := node.(*syntax.Export); ok {
			node = exported.Declaration
		}
		if class, ok := node.(*syntax.Class); ok {
			classes[class.Name.Name] = class
		}
	}
	return classes
}

func methodStub(head string) string {
	return head + " {\n    throw Error(\"Not implemented\")\n  }"
}

func (d *Document) implementMissingMember(class *syntax.Class, member string, signature analysis.MemberSignature, source []uint16, keyword string) CodeAction {
	offset := class.Range.End.Offset
	if offset > 0 && source[offset-1] == '}' {
		offset--
	}
	prefix := ""
	if len(class.PrimaryParameters) == 0 && len(class.Members) == 0 {
		prefix = "\n"
	}
	text := fmt.Sprintf("%s  override %s: %s\n", prefix, member, signature.ValueType)
	if signature.Method {
		head := fmt.Sprintf("override %s %s(%s): %s", keyword, member, signature.Parameters, signature.ValueType)
		text = prefix + "  " + methodStub(head) + "\n"
	}
	insertion := sourceOffsetRange(source, offset, offset)
	title := fmt.Sprintf("Implement missing member '%s' in class '%s'", member, class.Name.Name)
	return d.quickFix(title, Edit{insertion, text})
}
