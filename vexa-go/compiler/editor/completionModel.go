package editor

type CompletionItem struct {
	Label               string             `json:"label"`
	Kind                int                `json:"kind"`
	Detail              string             `json:"detail"`
	SortText            string             `json:"sortText,omitempty"`
	FilterText          string             `json:"filterText,omitempty"`
	InsertText          string             `json:"insertText,omitempty"`
	InsertTextFormat    int                `json:"insertTextFormat,omitempty"`
	Command             *CompletionCommand `json:"command,omitempty"`
	TextEdit            *Edit              `json:"textEdit,omitempty"`
	Documentation       string             `json:"documentation,omitempty"`
	AdditionalTextEdits []Edit             `json:"additionalTextEdits,omitempty"`
}

type CompletionCommand struct {
	Title   string `json:"title"`
	Command string `json:"command"`
}
