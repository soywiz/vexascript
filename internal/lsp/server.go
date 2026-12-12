package lsp

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/jsonrpc"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type server struct {
	out      io.Writer
	docs     map[string]*editor.Document
	roots    []string
	shutdown bool
}

type textDocument struct {
	URI  string `json:"uri"`
	Text string `json:"text"`
}

type diagnostic struct {
	Range    editor.Range `json:"range"`
	Severity int          `json:"severity"`
	Source   string       `json:"source"`
	Code     string       `json:"code"`
	Message  string       `json:"message"`
}

func Serve(in io.Reader, out io.Writer) error {
	s := server{out: out, docs: make(map[string]*editor.Document)}
	reader := bufio.NewReader(in)
	for {
		message, err := readMessage(reader)
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		var request jsonrpc.Request
		if err := json.Unmarshal(message, &request); err != nil {
			return err
		}
		if request.Method == "exit" {
			if !s.shutdown {
				return errors.New("LSP exited before shutdown")
			}
			return nil
		}
		if request.Notification() {
			if err := s.notify(request); err != nil {
				return err
			}
			continue
		}
		if err := writeMessage(out, s.request(request)); err != nil {
			return err
		}
	}
}

func (s *server) send(method string, params any) error {
	return writeMessage(s.out, map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

func (s *server) publish(uri string, doc *editor.Document) error {
	items := make([]diagnostic, 0)
	if doc != nil {
		if doc.Analysis != nil {
			for _, issue := range doc.Analysis.Issues {
				items = append(items, diagnostic{editor.FromSourceRange(issue.Range), 1, "vexa-sema", issue.Code, issue.Message})
			}
		} else {
			var lexError *lexer.Error
			var parseError *syntax.Error
			switch {
			case errors.As(doc.ParseError, &lexError):
				items = append(items, diagnostic{editor.FromSourceRange(lexError.Range), 1, "vexa-ls", "MYL1001", lexError.Message})
			case errors.As(doc.ParseError, &parseError):
				items = append(items, diagnostic{editor.FromSourceRange(parseError.Token.Range), 1, "vexa-ls", "MYL1000", parseError.Message})
			}
		}
	}
	return s.send("textDocument/publishDiagnostics", map[string]any{"uri": uri, "diagnostics": items})
}

func (s *server) notify(request jsonrpc.Request) error {
	if s.shutdown {
		return nil
	}
	if request.Method == "initialized" {
		return s.send("window/logMessage", map[string]any{"type": 3, "message": "VexaScript compiler version: " + vexascript.Version})
	}

	var params struct {
		TextDocument   textDocument
		ContentChanges []struct {
			Range *editor.Range
			Text  string
		}
	}
	if err := json.Unmarshal(request.Params, &params); err != nil || params.TextDocument.URI == "" {
		return nil
	}
	uri := params.TextDocument.URI
	switch request.Method {
	case "textDocument/didOpen":
		doc := editor.Open(uri, params.TextDocument.Text)
		s.docs[uri] = doc
		return s.publish(uri, doc)
	case "textDocument/didChange":
		if doc := s.docs[uri]; doc != nil {
			source := doc.Source
			for _, change := range params.ContentChanges {
				if change.Range == nil {
					source = change.Text
				} else {
					source = editor.Apply(source, editor.Edit{Range: *change.Range, NewText: change.Text})
				}
			}
			updated := editor.Open(uri, source)
			s.docs[uri] = updated
			return s.publish(uri, updated)
		}
	case "textDocument/didClose":
		delete(s.docs, uri)
		return s.publish(uri, nil)
	}
	return nil
}

func (s *server) initialize(request jsonrpc.Request) jsonrpc.Response {
	var params struct {
		RootURI          string
		RootPath         string
		WorkspaceFolders []textDocument
	}
	if err := json.Unmarshal(request.Params, &params); err != nil && len(request.Params) != 0 {
		return request.Fail(-32602, err.Error())
	}
	for _, folder := range params.WorkspaceFolders {
		if path, ok := editor.FilePath(folder.URI); ok {
			s.roots = append(s.roots, path)
		}
	}
	if len(s.roots) == 0 {
		if path, ok := editor.FilePath(params.RootURI); ok {
			s.roots = []string{path}
		} else if params.RootPath != "" {
			s.roots = []string{params.RootPath}
		}
	}

	return request.Reply(map[string]any{
		"serverInfo": map[string]string{"name": "VexaScript", "version": vexascript.Version},
		"capabilities": map[string]any{
			"textDocumentSync":           2,
			"definitionProvider":         true,
			"declarationProvider":        true,
			"documentSymbolProvider":     true,
			"documentFormattingProvider": true,
			"hoverProvider":              true,
			"referencesProvider":         true,
			"renameProvider":             map[string]bool{"prepareProvider": true},
			"signatureHelpProvider":      map[string][]string{"triggerCharacters": {"(", ","}, "retriggerCharacters": {","}},
			"workspaceSymbolProvider":    true,
		},
	})
}

func (s *server) request(request jsonrpc.Request) jsonrpc.Response {
	if s.shutdown {
		return request.Fail(-32600, "Server has shut down")
	}
	switch request.Method {
	case "initialize":
		return s.initialize(request)
	case "shutdown":
		s.shutdown = true
		return request.Reply(nil)
	}
	var params struct {
		TextDocument textDocument
		Position     editor.Position
		Query        string
		NewName      string
		Context      struct {
			IncludeDeclaration bool
		}
	}
	if err := json.Unmarshal(request.Params, &params); err != nil && len(request.Params) != 0 {
		return request.Fail(-32602, err.Error())
	}
	if request.Method == "workspace/symbol" {
		symbols := make([]editor.WorkspaceSymbol, 0)
		for _, root := range s.roots {
			symbols = append(symbols, editor.WorkspaceSymbols(root, params.Query)...)
		}
		return request.Reply(symbols)
	}
	if !strings.HasPrefix(request.Method, "textDocument/") {
		return request.Fail(-32601, "Method not found")
	}
	doc := s.docs[params.TextDocument.URI]
	if doc == nil {
		if path, ok := editor.FilePath(params.TextDocument.URI); ok {
			doc, _ = editor.FromDisk(path)
		}
	}
	if doc == nil {
		return request.Reply(nil)
	}
	switch request.Method {
	case "textDocument/documentSymbol":
		return request.Reply(doc.Symbols())
	case "textDocument/hover":
		return request.Reply(doc.Hover(params.Position))
	case "textDocument/formatting":
		edits, err := doc.Format()
		if err != nil {
			return request.Fail(-32603, err.Error())
		}
		return request.Reply(edits)
	case "textDocument/definition", "textDocument/declaration":
		return request.Reply(doc.Definition(params.Position))
	case "textDocument/references":
		return request.Reply(doc.References(params.Position, params.Context.IncludeDeclaration))
	case "textDocument/signatureHelp":
		return request.Reply(doc.SignatureHelp(params.Position))
	case "textDocument/prepareRename":
		refs := doc.References(params.Position, true)
		for _, match := range refs {
			if match.Range.Start.Line == params.Position.Line && match.Range.Start.Character <= params.Position.Character &&
				match.Range.End.Line == params.Position.Line && match.Range.End.Character >= params.Position.Character {
				return request.Reply(match.Range)
			}
		}
		return request.Reply(nil)
	case "textDocument/rename":
		edit, err := doc.Rename(params.Position, params.NewName)
		if err != nil {
			return request.Fail(-32602, err.Error())
		}
		return request.Reply(edit)
	default:
		return request.Fail(-32601, "Method not found")
	}
}
