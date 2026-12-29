package editor

import (
	"encoding/json"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) NullableAccessActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Program == nil {
		return nil
	}
	var requested []ActionDiagnostic
	for _, diagnostic := range diagnostics {
		if diagnostic.Message == analysis.NullableAccessMessage {
			requested = append(requested, diagnostic)
		}
	}
	if len(requested) == 0 {
		return nil
	}
	accesses := make(map[Range]bool)
	syntax.Walk(d.Program, func(node syntax.Node) {
		if member, ok := node.(*syntax.Member); ok && !member.Optional && !member.NonNullAsserted {
			if span, found := d.Program.MemberAccessRange(member); found {
				accesses[FromSourceRange(span)] = true
			}
		}
	})
	var actions []CodeAction
	for _, diagnostic := range requested {
		if !accesses[diagnostic.Range] {
			continue
		}
		delete(accesses, diagnostic.Range)
		optional := d.quickFix("Use optional access '?.'", Edit{diagnostic.Range, "?."})
		asserted := d.quickFix("Use non-null assertion '!.'", Edit{diagnostic.Range, "!."})
		optional.Diagnostics = []json.RawMessage{diagnostic.wire}
		asserted.Diagnostics = optional.Diagnostics
		actions = append(actions, optional, asserted)
	}
	return actions
}
