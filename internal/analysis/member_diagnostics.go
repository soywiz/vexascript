package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

const NullableAccessMessage = "Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'"

func (r *Result) checkNullableMemberAccess(member *syntax.Member, receiver string) {
	if r.skipTypeChecks || member.NonNullAsserted || optionalReceiver(member) || !nullishUnion(receiver) {
		return
	}
	span, found := r.program.MemberAccessRange(member)
	if !found {
		return
	}
	r.Issues = append(r.Issues, Issue{
		Code: "MYL2019", Range: span, Message: NullableAccessMessage,
	})
}

func optionalReceiver(expression syntax.Node) bool {
	switch node := expression.(type) {
	case *syntax.Member:
		return node.Optional || optionalReceiver(node.Object)
	case *syntax.Call:
		return node.Optional || optionalReceiver(node.Callee)
	default:
		return false
	}
}

func nullishUnion(name string) bool {
	if strings.HasSuffix(name, "?") && !strings.ContainsRune(name, '|') {
		return true
	}
	options := splitTypeList(name, '|')
	if len(options) < 2 {
		return false
	}
	for _, option := range options {
		if option == "null" || option == "undefined" || option == "void" {
			return true
		}
	}
	return false
}

func (r *Result) checkMissingMember(property *syntax.Identifier, receiver string) {
	class := r.classes[receiver].Declaration
	if receiver == "unknown" || property.Name != "constructor" && class != nil && class.ExtendsType == nil &&
		len(class.Delegates) == 0 && len(class.ImplementsTypes) == 0 && !class.Declared {
		r.addIssue(property, "MYL2004", "Property '%s' does not exist on type '%s'", property.Name, receiver)
	}
}
