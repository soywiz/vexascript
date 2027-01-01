package analysis

import (
	"strconv"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type patternMatch uint8

const (
	patternNeverMatches patternMatch = iota
	patternMayMatch
	patternAlwaysMatches
)

func (r *Result) narrowMatchPattern(subject syntax.Node, pattern *syntax.Pattern, scope *scope, matched bool) {
	if subject == nil || pattern == nil {
		return
	}
	if pattern.Kind == syntax.PatternObject {
		// A multi-field pattern may fail on a different field. Only a
		// single literal test can exclude the variant from later arms.
		if matched || len(pattern.Properties) == 1 {
			for _, field := range pattern.Properties {
				if field.Pattern == nil || field.Pattern.Kind != syntax.PatternLiteral {
					continue
				}
				if checked := r.comparedFlowType(field.Pattern.Operand); checked != "" {
					r.narrowDiscriminantField(subject, field.Key, scope, false, func(literal string) bool {
						return (literal == checked) == matched
					})
				}
			}
		}
		return
	}
	if pattern.Kind == syntax.PatternType {
		r.narrowInstance(subject, pattern.Type, scope, matched)
		return
	}
	r.narrowReference(subject, scope, func(member string) bool {
		match := matchTypePattern(pattern, member)
		if matched {
			return match != patternNeverMatches
		}
		return match != patternAlwaysMatches
	})
}

func matchTypePattern(pattern *syntax.Pattern, member string) patternMatch {
	switch pattern.Kind {
	case syntax.PatternCompare:
		value, err := strconv.ParseFloat(member, 64)
		operand, literal := numberLiteralValue(pattern.Operand)
		if err != nil || !literal {
			return patternMayMatch
		}
		var matches bool
		switch pattern.Operator {
		case "<":
			matches = value < operand
		case "<=":
			matches = value <= operand
		case ">":
			matches = value > operand
		case ">=":
			matches = value >= operand
		default:
			return patternMayMatch
		}
		if matches {
			return patternAlwaysMatches
		}
		return patternNeverMatches
	case syntax.PatternLiteral:
		if _, regex := pattern.Operand.(*syntax.RegExp); regex {
			if primitive := primitiveType(member); primitive != "" && primitive != "string" && primitive != "unknown" {
				return patternNeverMatches
			}
		}
	case syntax.PatternLogical:
		if len(pattern.Elements) == 2 {
			left := matchTypePattern(pattern.Elements[0], member)
			right := matchTypePattern(pattern.Elements[1], member)
			if pattern.Operator == "and" {
				return min(left, right)
			}
			if pattern.Operator == "or" {
				return max(left, right)
			}
		}
	}
	return patternMayMatch
}
