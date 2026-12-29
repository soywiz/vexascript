package editor

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) memberKeywordAction(member syntax.Node) (CodeAction, bool) {
	path, _ := FilePath(d.URI)
	directory := filepath.Dir(path)
	switch member := member.(type) {
	case *syntax.Field:
		if member.DeclarationKind != "" {
			return CodeAction{}, false
		}
		if member.Readonly {
			header := lexer.Range{Start: member.Range.Start, End: member.Name.Range.Start}
			if span, found := d.Program.IdentifierRange(header, "readonly"); found {
				keyword := project.ImmutableDeclaration(directory)
				title := fmt.Sprintf("Replace 'readonly' with '%s'", keyword)
				return d.quickFix(title, Edit{FromSourceRange(span), keyword}), true
			}
		}
		return d.addMemberKeyword(member.Name, "var")
	case *syntax.Method:
		if member.DeclarationKind != "" {
			return CodeAction{}, false
		}
		switch member.Accessor {
		case "":
			return d.addMemberKeyword(member.Name, project.FunctionDeclaration(directory))
		case "get":
			header := lexer.Range{Start: member.Range.Start, End: member.Name.Range.Start}
			if _, explicit := d.Program.IdentifierRange(header, "get"); explicit {
				return CodeAction{}, false
			}
			first, _, _ := d.Program.BoundaryTokens(header)
			switch first.Value.String() {
			case "var", "val", "let", "const":
				return CodeAction{}, false
			}
			return d.addMemberKeyword(member.Name, "var")
		}
	}
	return CodeAction{}, false
}

func (d *Document) addMemberKeyword(name *syntax.Identifier, keyword string) (CodeAction, bool) {
	first, _, found := d.Program.BoundaryTokens(name.Range)
	if !found {
		return CodeAction{}, false
	}
	title := fmt.Sprintf("Add '%s' keyword", keyword)
	span := first.Range
	if strings.HasPrefix(name.Name, "operator") && name.Name != "operator" {
		span = name.Range
	}
	return d.quickFix(title, Edit{FromSourceRange(span), keyword + " " + name.Name}), true
}
