package editor

import (
	"fmt"
	"path/filepath"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) declarationKeywordActions(position Position) []CodeAction {
	var from string
	var span Range
	var variable *syntax.Variable
	var matchSize int
	considerToken := func(node syntax.Node, text string, location lexer.Range, binding *syntax.Variable) {
		tokenRange := FromSourceRange(location)
		if !tokenRange.contains(position) {
			return
		}
		size := rangeSize(LSPRange(node))
		if from == "" || size < matchSize {
			from, span, variable, matchSize = text, tokenRange, binding, size
		}
	}
	considerFunction := func(node syntax.Node, name *syntax.Identifier, keyword string) {
		switch keyword {
		case "fn", "fun", "func", "function":
			header := lexer.Range{Start: node.Location().Start, End: name.Range.Start}
			if token, found := d.Program.IdentifierRange(header, keyword); found {
				considerToken(node, keyword, token, nil)
			}
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !LSPRange(node).contains(position) {
			return false
		}
		switch node := node.(type) {
		case *syntax.Function:
			considerFunction(node, node.Name, node.DeclarationKind)
		case *syntax.Method:
			considerFunction(node, node.Name, node.DeclarationKind)
		case *syntax.InterfaceMethod:
			considerFunction(node, node.Name, node.DeclarationKind)
		case *syntax.Variable:
			token, _, found := d.Program.BoundaryTokens(node.Range)
			if found && token.Kind == lexer.Identifier && token.Value.String() == node.DeclarationKind {
				considerToken(node, node.DeclarationKind, token.Range, node)
			}
		}
		return true
	}, nil)
	if from == "" {
		return nil
	}
	path, _ := FilePath(d.URI)
	directory := filepath.Dir(path)
	replace := func(to string) CodeAction {
		return d.quickFix(fmt.Sprintf("Replace '%s' with '%s'", from, to), Edit{span, to})
	}
	if variable == nil {
		if canonical := project.FunctionDeclaration(directory); canonical != from {
			return []CodeAction{replace(canonical)}
		}
		return nil
	}
	immutable := project.ImmutableDeclaration(directory)
	switch from {
	case "const", "val":
		if immutable == from {
			return []CodeAction{replace("var")}
		}
		return []CodeAction{replace(immutable)}
	case "let":
		if d.anyReassigned(variable.BindingIdentifiers()) {
			return []CodeAction{replace("var")}
		}
		return []CodeAction{replace("var"), replace(immutable)}
	case "var":
		if !d.anyReassigned(variable.BindingIdentifiers()) {
			return []CodeAction{replace(immutable)}
		}
	}
	return nil
}

func (d *Document) anyReassigned(bindings []*syntax.Identifier) bool {
	names := make(map[string]bool, len(bindings))
	for _, name := range bindings {
		names[name.Name] = true
	}
	reassigned := false
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		var target syntax.Node
		switch node := node.(type) {
		case *syntax.Binary:
			if node.Kind == syntax.AssignmentExpression {
				target = node.Left
			}
		case *syntax.Update:
			target = node.Argument
		}
		if identifier, ok := target.(*syntax.Identifier); ok && names[identifier.Name] {
			reassigned = true
		}
		return !reassigned
	}, nil)
	return reassigned
}
