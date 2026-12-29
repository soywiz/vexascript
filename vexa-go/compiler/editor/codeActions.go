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
	return CodeAction{Title: title, Kind: "quickfix", Edit: WorkspaceEdit{Changes: map[string][]Edit{d.URI: edits}}}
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
