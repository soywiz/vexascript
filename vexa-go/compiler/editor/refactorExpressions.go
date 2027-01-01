package editor

import (
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Only move a value evaluated first, unconditionally, in this statement.
// Descending into a callback, a short-circuited operand or a later argument
// would change when the expression runs and which bindings it sees.
func firstValue(statement syntax.Node) syntax.Node {
	switch node := statement.(type) {
	case *syntax.Expression:
		if node.Kind == syntax.ReturnStatement {
			return node.Expression
		}
	case *syntax.Variable:
		if len(node.Declarations) == 0 && node.AnnotationMetadata == nil {
			return node.Initializer
		}
	}
	return nil
}

func firstOperand(node syntax.Node) syntax.Node {
	if binary, ok := node.(*syntax.Binary); ok && binary.Kind == syntax.BinaryExpression && binary.Operator != "is" && binary.Operator != "|>" {
		return binary.Left
	}
	return nil
}

func movableExpression(expr syntax.Node) bool {
	safe := true
	syntax.Walk(expr, func(node syntax.Node) {
		switch n := node.(type) {
		case *syntax.Identifier:
			switch n.Name {
			case "arguments", "this", "super", "eval":
				safe = false
			}
		case *syntax.Unary:
			switch n.Operator {
			case "await", "yield", "yield*", "go":
				safe = false
			}
		case *syntax.Arrow, *syntax.FunctionValue, *syntax.Block:
			safe = false
		}
	})
	return safe
}

// Parentheses belong to their grouped expression in the source but can
// sit outside its AST token bounds. Never move a fragment with a lost bracket.
func completeExpression(source string) bool {
	if !strings.ContainsAny(source, "()") {
		return true
	}
	parsed, err := syntax.Parse("const extracted = "+source, lexer.Options{JSX: true})
	return err == nil && len(parsed.Body) == 1
}

func selectedExpression(source []uint16, value syntax.Node, selection Range) string {
	span := value.Location()
	first, last := span.Start, span.End
	if first.Line != selection.Start.Line || last.Line != selection.End.Line {
		return ""
	}
	start := first.Offset + selection.Start.Character - first.Column
	end := last.Offset + selection.End.Character - last.Column
	if start < 0 || end > len(source) || start > first.Offset || end < last.Offset ||
		strings.Trim(string(utf16.Decode(source[start:first.Offset])), "( \t") != "" ||
		strings.Trim(string(utf16.Decode(source[last.Offset:end])), ") \t") != "" {
		return ""
	}
	original := string(utf16.Decode(source[start:end]))
	if strings.TrimSpace(original) != original || !completeExpression(original) {
		return ""
	}
	return original
}

func (d *Document) inlineVariable(source []uint16, variable *syntax.Variable, name *syntax.Identifier, next syntax.Node) *CodeAction {
	binding := d.Analysis.Bindings[name]
	if binding == nil || variable.TypeAnnotation != nil || variable.DeclarationKind != "val" && variable.DeclarationKind != "const" ||
		next.Location().Start.Line != variable.Range.End.Line+1 || !safeNodeGap(source, variable.Initializer, next) || !movableExpression(variable.Initializer) {
		return nil
	}
	// A comment before the initializer would disappear with the binding.
	prefix := source[variable.Range.Start.Offset:variable.Initializer.Location().Start.Offset]
	if slices.Contains(prefix, '/') {
		return nil
	}
	var reference *syntax.Identifier
	for id, resolved := range d.Analysis.Bindings {
		if resolved != binding || id == name {
			continue
		}
		if reference != nil {
			return nil
		}
		reference = id
	}
	original := sourceSpanText(source, variable.Initializer.Location())
	if reference == nil || !completeExpression(original) {
		return nil
	}
	for use := firstValue(next); use != nil; use = firstOperand(use) {
		if use != reference {
			continue
		}
		span := Range{Start: Position{Line: variable.Range.Start.Line}, End: Position{Line: variable.Range.End.Line + 1}}
		action := d.quickFix("Inline variable", Edit{span, ""}, Edit{LSPRange(reference), "(" + original + ")"})
		action.Kind = CodeActionKindRefactorInline
		return &action
	}
	return nil
}

func (d *Document) ExpressionRefactors(selection Range) []CodeAction {
	if d == nil || d.Program == nil || d.Analysis == nil || d.lexerOptions().TypeScript || compare(selection.Start, selection.End) >= 0 {
		return nil
	}
	var actions []CodeAction
	source := utf16.Encode([]rune(d.Source))
	eol := "\n"
	if strings.Contains(d.Source, "\r\n") {
		eol = "\r\n"
	}
	// Top-level declarations in .vx are implicitly exported. Keep new names
	// local and only inline bindings whose entire scope is visible here.
	syntax.Walk(d.Program, func(node syntax.Node) {
		block, ok := node.(*syntax.Block)
		if !ok || !containsRange(LSPRange(block), selection) {
			return
		}
		for index, statement := range block.Body {
			span := LSPRange(statement)
			if !containsRange(span, selection) {
				continue
			}
			indent := sourceLineIndent(source, statement.Location().Start.Offset)
			if len(indent) != span.Start.Character {
				continue
			}
			root := firstValue(statement)
			if root == nil {
				continue
			}
			if variable, ok := statement.(*syntax.Variable); ok && index+1 < len(block.Body) {
				if name, ok := variable.Name.(*syntax.Identifier); ok && LSPRange(name) == selection {
					if action := d.inlineVariable(source, variable, name, block.Body[index+1]); action != nil {
						actions = append(actions, *action)
					}
					continue
				}
			}
			for value := root; value != nil; value = firstOperand(value) {
				original := selectedExpression(source, value, selection)
				if original == "" || !movableExpression(value) {
					continue
				}
				switch expr := value.(type) {
				case *syntax.Binary:
					if expr.Kind != syntax.BinaryExpression {
						continue
					}
				case *syntax.Call, *syntax.New, *syntax.Member, *syntax.Unary:
				default:
					continue
				}
				name := "extracted"
				for i := 2; strings.Contains(d.Source, name); i++ {
					name = "extracted" + strconv.Itoa(i)
				}

				path, _ := FilePath(d.URI)
				dir := filepath.Dir(path)
				add := func(title, kind, declaration, replacement string) {
					action := d.quickFix(title, Edit{Range{span.Start, span.Start}, declaration + original + eol + indent}, Edit{selection, replacement})
					action.Kind = kind
					actions = append(actions, action)
				}
				add("Extract to variable", CodeActionKindRefactorExtractVariable, project.ImmutableDeclaration(dir)+" "+name+" = ", name)
				add("Extract to function", CodeActionKindRefactorExtractFunction, project.FunctionDeclaration(dir)+" "+name+"() => ", name+"()")
				return
			}
		}
	})
	return actions
}
