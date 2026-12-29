package editor

import (
	"strings"
)

// MemberSession retains one list for clients that report workspace changes.
// Only the identifier under the cursor may change. The receiver, imports,
// other call arguments and the text after the identifier must all match.
type MemberSession struct {
	uri, before, after, prefix string
	start                      Position
	items                      []CompletionItem
}

func (session *MemberSession) Clear() {
	if session != nil {
		*session = MemberSession{}
	}
}

func (session *MemberSession) remember(d *Document, position Position, items []CompletionItem) {
	offset := byteOffset(d.Source, position)
	start := completionPrefixStart(d.Source, offset)
	end := completionPrefixEnd(d.Source, offset)
	session.uri, session.before, session.after = d.URI, d.Source[:start], d.Source[end:]
	session.prefix = strings.ToLower(d.Source[start:offset])
	session.start = Position{position.Line, position.Character - identifierColumns(d.Source[start:offset])}
	session.items = items
}

func (session *MemberSession) Matches(uri, source string) bool {
	if session == nil || session.uri != uri || len(session.items) == 0 ||
		len(source) < len(session.before)+len(session.after) ||
		!strings.HasPrefix(source, session.before) || !strings.HasSuffix(source, session.after) {
		return false
	}
	end := len(source) - len(session.after)
	return completionPrefixStart(source, end) == len(session.before)
}

// Filter returns copies so an edit for a quoted key always replaces the
// full current identifier, including the suffix beyond the cursor.
func (session *MemberSession) Filter(d *Document, cursor Position) ([]CompletionItem, bool) {
	if d == nil || !session.Matches(d.URI, d.Source) || cursor.Line != session.start.Line {
		return nil, false
	}
	identifier := d.Source[len(session.before) : len(d.Source)-len(session.after)]
	count := cursor.Character - session.start.Character
	size := identifierColumns(identifier)
	if count < 0 || count > size {
		return nil, false
	}
	prefix := strings.ToLower(identifier[:byteOffset(identifier, Position{0, count})])
	if !strings.HasPrefix(prefix, session.prefix) {
		return nil, false
	}
	items := make([]CompletionItem, 0, len(session.items))
	for _, item := range session.items {
		if !strings.HasPrefix(strings.ToLower(item.Label), prefix) {
			continue
		}
		if item.TextEdit != nil {
			edit := *item.TextEdit
			edit.Range.End.Character = session.start.Character + size
			item.TextEdit = &edit
		}
		items = append(items, item)
	}
	return items, true
}
