package editor

import (
	"encoding/json"
)

type CodeActionCommand struct {
	Title     string                    `json:"title"`
	Command   string                    `json:"command"`
	Arguments []DependencyInstallTarget `json:"arguments,omitempty"`
}

type CodeAction struct {
	Title       string             `json:"title"`
	Kind        string             `json:"kind"`
	Edit        WorkspaceEdit      `json:"edit,omitzero"`
	Diagnostics []json.RawMessage  `json:"diagnostics,omitempty"`
	Command     *CodeActionCommand `json:"command,omitempty"`
}

type ActionDiagnostic struct {
	Source, Message string
	Code            any
	Data            json.RawMessage
	Range           Range
	wire            json.RawMessage
}

func (d *ActionDiagnostic) UnmarshalJSON(input []byte) error {
	type diagnostic ActionDiagnostic
	if err := json.Unmarshal(input, (*diagnostic)(d)); err != nil {
		return err
	}
	return d.wire.UnmarshalJSON(input)
}

func (d *Document) quickFix(title string, edits ...Edit) CodeAction {
	return CodeAction{Title: title, Kind: CodeActionKindQuickFix, Edit: WorkspaceEdit{Changes: map[string][]Edit{d.URI: edits}}}
}

func sourceOffsetRange(source []uint16, start, end int) Range {
	position := Position{}
	var from Position
	for index, unit := range source[:end] {
		if index == start {
			from = position
		}
		if unit == '\n' {
			position.Line++
			position.Character = 0
		} else {
			position.Character++
		}
	}
	if start == end {
		from = position
	}
	return Range{from, position}
}

// ResolveDeferredCodeAction materializes the edit only when the client needs it.
func ResolveDeferredCodeAction(params json.RawMessage) json.RawMessage {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(params, &fields); err != nil {
		return params
	}
	var edit struct {
		Changes         map[string]json.RawMessage
		DocumentChanges []json.RawMessage
	}
	if err := json.Unmarshal(fields["edit"], &edit); err == nil && (len(edit.Changes) > 0 || len(edit.DocumentChanges) > 0) {
		return params
	}
	var data struct {
		Kind      string
		Edit      json.RawMessage
		PriorData json.RawMessage
	}
	if err := json.Unmarshal(fields["data"], &data); err != nil || data.Kind != "vexa.deferredEdit" || len(data.Edit) == 0 || string(data.Edit) == "null" {
		return params
	}
	fields["edit"] = data.Edit
	if data.PriorData == nil {
		delete(fields, "data")
	} else {
		fields["data"] = data.PriorData
	}
	resolved, _ := json.Marshal(fields)
	return resolved
}
