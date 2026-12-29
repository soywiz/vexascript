package editor

import (
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/formatting"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ifChainBranch struct {
	condition syntax.Node
	body      syntax.Node
}

type ifChain struct {
	branches []ifChainBranch
	fallback syntax.Node
	span     lexer.Range
}

func (d *Document) matchCodeActions(source []uint16, point Position) []CodeAction {
	if d.Program.TypeScript {
		return nil
	}
	var actions []CodeAction
	var target syntax.Node
	var standalone *syntax.Match
	var terminating *ifChain
	elseChildren := make(map[*syntax.If]bool)
	inspectStatements := func(statements []syntax.Node) {
		for _, node := range statements {
			statement, ok := node.(*syntax.Expression)
			if !ok || statement.Kind != syntax.ExpressionStatement {
				continue
			}
			if match, ok := statement.Expression.(*syntax.Match); ok && LSPRange(match).contains(point) &&
				(standalone == nil || rangeSize(LSPRange(match)) < rangeSize(LSPRange(standalone))) {
				standalone = match
			}
		}
		if run := terminatingIfChain(source, statements, point); run != nil &&
			(terminating == nil || rangeSize(FromSourceRange(run.span)) < rangeSize(FromSourceRange(terminating.span))) {
			terminating = run
		}
	}
	inspectStatements(d.Program.Body)
	syntax.Walk(d.Program, func(node syntax.Node) {
		switch statement := node.(type) {
		case *syntax.Block:
			inspectStatements(statement.Body)
		case *syntax.If:
			if child, ok := statement.ElseBranch.(*syntax.If); ok {
				elseChildren[child] = true
			}
			if elseChildren[statement] || collectIfChain(statement) == nil {
				return
			}
			if preferredCodeActionTarget(statement, target, point) {
				target = statement
			}
		case *syntax.Match:
			if reversibleMatch(statement) && preferredCodeActionTarget(statement, target, point) {
				target = statement
			}
		}
	})
	if standalone != nil {
		if action := d.extractMatchOperation(source, standalone); action != nil {
			actions = append(actions, *action)
		}
	}
	if terminating != nil {
		actions = append(actions, d.ifToMatch(source, terminating))
	}
	switch target := target.(type) {
	case *syntax.If:
		actions = append(actions, d.ifToMatch(source, collectIfChain(target)))
	case *syntax.Match:
		actions = append(actions, d.matchToIf(source, target, target == standalone))
	}
	return actions
}

func preferredCodeActionTarget(candidate, selected syntax.Node, point Position) bool {
	span := LSPRange(candidate)
	return span.contains(point) && (selected == nil || rangeSize(span) < rangeSize(LSPRange(selected)))
}

func collectIfChain(node *syntax.If) *ifChain {
	result := &ifChain{span: node.Range}
	for current := node; ; {
		result.branches = append(result.branches, ifChainBranch{current.Condition, current.ThenBranch})
		if next, chained := current.ElseBranch.(*syntax.If); chained {
			current = next
			continue
		}
		result.fallback = current.ElseBranch
		break
	}
	if len(result.branches) < 2 || result.fallback == nil {
		return nil
	}
	return result
}

func terminatingStatement(node syntax.Node) bool {
	if block, ok := node.(*syntax.Block); ok && len(block.Body) > 0 {
		node = block.Body[len(block.Body)-1]
	}
	switch statement := node.(type) {
	case *syntax.Expression:
		return statement.Kind == syntax.ReturnStatement
	case *syntax.BranchStatement:
		return statement.Kind == syntax.ContinueStatement
	}
	return false
}

func terminatingIfChain(source []uint16, statements []syntax.Node, point Position) *ifChain {
	var best *ifChain
	for i := 0; i < len(statements); {
		chain := &ifChain{span: statements[i].Location()}
		var previous syntax.Node
		for i < len(statements) {
			next, ok := statements[i].(*syntax.If)
			if !ok || next.ElseBranch != nil || !terminatingStatement(next.ThenBranch) || previous != nil && !safeNodeGap(source, previous, next) {
				break
			}
			chain.branches = append(chain.branches, ifChainBranch{next.Condition, next.ThenBranch})
			previous = next
			chain.span.End = next.Range.End
			i++
		}
		if len(chain.branches) == 0 {
			i++
			continue
		}
		if len(chain.branches) == 1 {
			continue
		}
		if i < len(statements) {
			if fallback, ok := statements[i].(*syntax.Expression); ok && fallback.Kind == syntax.ReturnStatement && safeNodeGap(source, previous, fallback) {
				chain.fallback = fallback
				chain.span.End = fallback.Range.End
			}
		}
		span := FromSourceRange(chain.span)
		if span.contains(point) && (best == nil || rangeSize(span) < rangeSize(FromSourceRange(best.span))) {
			best = chain
		}
	}
	return best
}

func safeNodeGap(source []uint16, left, right syntax.Node) bool {
	for _, unit := range source[left.Location().End.Offset:right.Location().Start.Offset] {
		if unit != ';' && !unicode.IsSpace(rune(unit)) {
			return false
		}
	}
	return true
}

func stableMatchSubject(node syntax.Node) bool {
	switch value := node.(type) {
	case *syntax.Identifier:
		return true
	case *syntax.Member:
		_, named := value.Property.(*syntax.Identifier)
		return !value.Computed && named && stableMatchSubject(value.Object)
	}
	return false
}

func matchSubject(source []uint16, branches []ifChainBranch) (string, []string) {
	var subject string
	patterns := make([]string, 0, len(branches))
	for _, branch := range branches {
		comparison, ok := branch.condition.(*syntax.Binary)
		if !ok || comparison.Operator != "===" || !canUseStrictComparisonAsPattern(comparison.Right) {
			return "", nil
		}
		if _, ok := comparison.Left.(*syntax.Identifier); !ok {
			return "", nil
		}
		left, right := matchSource(source, comparison.Left), matchSource(source, comparison.Right)
		if left == "" || right == "" || subject != "" && subject != left {
			return "", nil
		}
		subject = left
		patterns = append(patterns, right)
	}
	return subject, patterns
}

func canUseStrictComparisonAsPattern(node syntax.Node) bool {
	literal, ok := node.(*syntax.Literal)
	if !ok {
		return false
	}
	switch literal.Kind {
	case syntax.IntLiteral, syntax.FloatLiteral:
		// Match uses Object.is, which distinguishes positive and negative zero.
		value, ok := literal.Value.(float64)
		return ok && value != 0
	case syntax.BigIntLiteral, syntax.LongLiteral, syntax.StringLiteral, syntax.CharacterLiteral, syntax.BooleanLiteral, syntax.NullLiteral, syntax.UndefinedLiteral:
		return true
	default:
		return false
	}
}

func (d *Document) ifToMatch(source []uint16, chain *ifChain) CodeAction {
	subject, patterns := matchSubject(source, chain.branches)
	title, header := "Convert if chain to condition match", "match {"
	if subject != "" {
		title, header = "Convert if chain to subject match", "match ("+subject+") {"
	}
	lines := []string{header}
	for index, branch := range chain.branches {
		condition := matchSource(source, branch.condition)
		if patterns != nil {
			condition = patterns[index]
		}
		lines = append(lines, condition+" -> "+matchSource(source, branch.body))
	}
	if chain.fallback != nil {
		lines = append(lines, "else -> "+matchSource(source, chain.fallback))
	}
	lines = append(lines, "}")
	return d.quickFix(title, Edit{FromSourceRange(chain.span), formatMatchReplacement(source, chain.span.Start.Offset, strings.Join(lines, "\n"))})
}

func reversibleMatch(match *syntax.Match) bool {
	if _, identifier := match.Subject.(*syntax.Identifier); match.Subject != nil && !identifier {
		return false
	}
	hasCondition := false
	for _, arm := range match.Arms {
		if hasPatternBinding(arm.Pattern) {
			return false
		}
		hasCondition = hasCondition || arm.Pattern != nil || arm.Condition != nil
	}
	return hasCondition
}

func hasPatternBinding(pattern *syntax.Pattern) bool {
	if pattern == nil {
		return false
	}
	if pattern.Kind == syntax.PatternBinding {
		return true
	}
	for _, element := range pattern.Elements {
		if hasPatternBinding(element) {
			return true
		}
	}
	for _, property := range pattern.Properties {
		if hasPatternBinding(property.Pattern) {
			return true
		}
	}
	return false
}

func (d *Document) matchToIf(source []uint16, match *syntax.Match, standalone bool) CodeAction {
	title := "Convert condition match to if chain"
	if match.Subject != nil {
		title = "Convert subject match to if chain"
	}
	indent := sourceLineIndent(source, match.Range.Start.Offset)
	branches := make([]string, 0, len(match.Arms))
	for _, arm := range match.Arms {
		var body string
		if _, nested := arm.Body.(*syntax.If); nested {
			body = "{\n" + indent + "  " + rebaseMatchSource(source, arm.Body, indent+"  ") + "\n" + indent + "}"
		} else {
			body = rebaseMatchSource(source, arm.Body, indent)
		}
		if arm.Pattern == nil && arm.Condition == nil {
			branches = append(branches, body)
			continue
		}
		condition := sourceSpanText(source, arm.ConditionRange)
		if arm.Pattern != nil {
			condition = matchSource(source, match.Subject) + " is " + condition
		}
		branches = append(branches, "if ("+condition+") "+body)
	}
	replacement := strings.Join(branches, " else ")
	if !standalone {
		replacement = "(" + replacement + ")"
	}
	return d.quickFix(title, Edit{LSPRange(match), replacement})
}

func (d *Document) extractMatchOperation(source []uint16, match *syntax.Match) *CodeAction {
	values := make([]syntax.Node, 0, len(match.Arms))
	hasFallback := false
	var target string
	for i, arm := range match.Arms {
		hasFallback = hasFallback || arm.Pattern == nil && arm.Condition == nil
		statement := singleMatchStatement(source, arm.Body)
		if returned, ok := statement.(*syntax.Expression); ok && returned.Kind == syntax.ReturnStatement && returned.Expression != nil {
			if i != 0 && target != "" {
				return nil
			}
			values = append(values, returned.Expression)
			continue
		}
		if wrapper, ok := statement.(*syntax.Expression); ok && wrapper.Kind == syntax.ExpressionStatement {
			statement = wrapper.Expression
		}
		assignment, ok := statement.(*syntax.Binary)
		if !ok || assignment.Kind != syntax.AssignmentExpression || assignment.Operator != "=" || !stableMatchSubject(assignment.Left) {
			return nil
		}
		name := matchSource(source, assignment.Left)
		if i == 0 {
			target = name
		} else if target != name {
			return nil
		}
		values = append(values, assignment.Right)
	}
	if !hasFallback {
		return nil
	}
	title, prefix := "Move return outside match", "return "
	if target != "" {
		title, prefix = "Move assignment outside match", target+" = "
	}
	var replacement strings.Builder
	replacement.WriteString(prefix)
	previous := match.Range.Start.Offset
	for i, arm := range match.Arms {
		span := arm.Body.Location()
		replacement.WriteString(string(utf16.Decode(source[previous:span.Start.Offset])))
		replacement.WriteString(matchSource(source, values[i]))
		previous = span.End.Offset
	}
	replacement.WriteString(string(utf16.Decode(source[previous:match.Range.End.Offset])))
	action := d.quickFix(title, Edit{LSPRange(match), formatMatchReplacement(source, match.Range.Start.Offset, replacement.String())})
	return &action
}

func singleMatchStatement(source []uint16, node syntax.Node) syntax.Node {
	block, wrapped := node.(*syntax.Block)
	if !wrapped {
		return node
	}
	if len(block.Body) != 1 {
		return nil
	}
	statement := block.Body[0]
	span := statement.Location()
	for _, gap := range [][]uint16{source[block.Range.Start.Offset+1 : span.Start.Offset], source[span.End.Offset : block.Range.End.Offset-1]} {
		for _, unit := range gap {
			if unit != ';' && !unicode.IsSpace(rune(unit)) {
				return nil
			}
		}
	}
	return statement
}

func matchSource(source []uint16, node syntax.Node) string {
	return sourceSpanText(source, node.Location())
}

func sourceSpanText(source []uint16, span lexer.Range) string {
	return strings.TrimSpace(string(utf16.Decode(source[span.Start.Offset:span.End.Offset])))
}

func sourceLineIndent(source []uint16, offset int) string {
	line := offset
	for line > 0 && source[line-1] != '\n' {
		line--
	}
	end := line
	for end < len(source) && (source[end] == ' ' || source[end] == '\t') {
		end++
	}
	return string(utf16.Decode(source[line:end]))
}

func rebaseMatchSource(source []uint16, node syntax.Node, indent string) string {
	text := matchSource(source, node)
	lines := strings.Split(text, "\n")
	if len(lines) == 1 {
		return text
	}
	previous := sourceLineIndent(source, node.Location().Start.Offset)
	for i := 1; i < len(lines); i++ {
		line, removed := strings.CutPrefix(lines[i], previous)
		if !removed {
			line = strings.TrimLeftFunc(lines[i], unicode.IsSpace)
		}
		lines[i] = indent + line
	}
	return strings.Join(lines, "\n")
}

func formatMatchReplacement(source []uint16, start int, replacement string) string {
	if formatted, err := formatting.Format(replacement); err == nil {
		replacement = formatted
	}
	return strings.ReplaceAll(replacement, "\n", "\n"+sourceLineIndent(source, start))
}
