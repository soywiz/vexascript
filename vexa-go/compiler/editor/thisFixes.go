package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) removeThisFix(member *syntax.Member, position Position) *CodeAction {
	receiver, explicit := member.Object.(*syntax.Identifier)
	property, named := member.Property.(*syntax.Identifier)
	if !explicit || !named || receiver.Name != "this" || member.Computed || !LSPRange(property).contains(position) {
		return nil
	}
	start, end := LSPRange(receiver).Start, LSPRange(property).Start
	edit := Edit{Range{start, end}, ""}
	text := Apply(d.Source, edit)
	updated := Open(d.URI, text)
	if _, id := updated.bindingAt(start); id == nil || updated.Analysis.ReceiverNames[id] != "this" {
		return nil
	}
	action := d.quickFix("Remove 'this.' from '"+property.Name+"'", edit)
	return &action
}
