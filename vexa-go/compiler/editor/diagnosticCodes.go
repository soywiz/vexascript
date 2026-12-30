package editor

import (
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
)

var (
	importIdentifier          = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*`)
	undefinedVariableMessage  = regexp.MustCompile(analysis.PatternUndefinedVariable)
	missingClassMemberMessage = regexp.MustCompile(analysis.PatternMissingMember)
	unknownTypeMessage        = regexp.MustCompile(analysis.PatternUnknownType)
	assignmentMismatchMessage = regexp.MustCompile(analysis.PatternTypeMismatch)
	missingOverride           = regexp.MustCompile(analysis.PatternMissingOverrideModifier)
	callTooFew                = regexp.MustCompile(analysis.PatternCallTooFewArguments)
	callTooMany               = regexp.MustCompile(analysis.PatternCallTooManyArguments)
	callUnexpected            = regexp.MustCompile(analysis.PatternCallUnexpectedArgument)
	callMismatch              = regexp.MustCompile(analysis.PatternCallArgumentTypeMismatch)
)

func importableDiagnosticName(message string) string {
	for _, pattern := range []*regexp.Regexp{undefinedVariableMessage, missingClassMemberMessage, unknownTypeMessage} {
		if match := pattern.FindStringSubmatch(message); match != nil {
			return importIdentifier.FindString(strings.TrimSpace(match[1]))
		}
	}
	return ""
}

const (
	callArityMismatch = "arity"
	callExtraArgument = "extra"
	callTypeMismatch  = "type"
)

func getCallDiagnosticKind(diagnostic ActionDiagnostic) string {
	if diagnostic.Source != "vexa-sema" {
		return ""
	}
	switch diagnostic.Code {
	case analysis.CodeCallTooFewArguments, analysis.CodeCallTooManyArguments:
		return callArityMismatch
	case analysis.CodeCallUnexpectedArgument:
		return callExtraArgument
	case analysis.CodeCallArgumentTypeMismatch:
		return callTypeMismatch
	}
	return callDiagnosticKindFromMessage(diagnostic.Message)
}

func callDiagnosticKindFromMessage(message string) string {
	switch {
	case callTooFew.MatchString(message), callTooMany.MatchString(message):
		return callArityMismatch
	case callUnexpected.MatchString(message):
		return callExtraArgument
	case callMismatch.MatchString(message):
		return callTypeMismatch
	}
	return ""
}
