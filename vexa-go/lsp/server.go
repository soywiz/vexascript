package lsp

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/editor"
	"github.com/soywiz/vexascript/vexa-go/jsonrpc"
	"github.com/soywiz/vexascript/vexa-go/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/syntax"
)

type server struct {
	out               io.Writer
	docs              map[string]openDocument
	documentURIs      []string
	roots             []string
	shutdown          bool
	referenceCodeLens bool
	inlayParameters   bool
	inlayTypes        bool
	nextRequest       uint64
	configurationID   uint64
	timings           bool
	timingCacheEvents bool
	memberSession     *editor.MemberSession
	imports           editor.ImportIndex
	artifacts         map[string]*documentArtifacts
}

type openDocument struct {
	*editor.Document
	version      int
	declarations *modulegraph.EditorDeclarations
	dependencies map[string]bool
	dirty        bool
}

type textDocument struct {
	URI     string `json:"uri"`
	Text    string `json:"text"`
	Version int    `json:"version"`
}

func (s *server) workspace() editor.Workspace {
	return editor.Workspace{Roots: s.roots, Imports: &s.imports, OpenURIs: s.documentURIs, OpenDocument: func(uri string) *editor.Document {
		return s.currentDocument(uri).Document
	}}
}

// ErrUncleanShutdown marks the end of a connection before an LSP shutdown request.
var ErrUncleanShutdown = errors.New("LSP exited before shutdown")

func Serve(in io.Reader, out io.Writer) error {
	s := server{out: out, docs: make(map[string]openDocument)}
	reader := bufio.NewReader(in)
	for {
		message, err := readMessage(reader)
		if err == io.EOF {
			if s.shutdown {
				return nil
			}
			return ErrUncleanShutdown
		}
		if err != nil {
			return err
		}
		var request jsonrpc.Request
		if err := json.Unmarshal(message, &request); err != nil {
			return err
		}
		if request.Method == "" && !request.Notification() {
			if err := s.handleClientResponse(message); err != nil {
				return err
			}
			continue
		}
		if request.Method == "exit" {
			if !s.shutdown {
				return ErrUncleanShutdown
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

func (s *server) notify(request jsonrpc.Request) error {
	if s.timings {
		defer s.logOperationTiming(request.Method, time.Now())
	}
	if s.shutdown {
		return nil
	}
	switch request.Method {
	case "initialized":
		return s.send("window/logMessage", map[string]any{"type": 3, "message": "VexaScript compiler version: " + vexascript.Version})
	case "workspace/didChangeConfiguration":
		return s.requestConfiguration()
	case "workspace/didChangeWatchedFiles":
		return s.refreshDocuments()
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
		s.memberSession.Clear()
		doc := s.analyzeDocument(uri, params.TextDocument.Text, params.TextDocument.Version)
		if _, alreadyOpen := s.docs[uri]; !alreadyOpen {
			s.documentURIs = append(s.documentURIs, uri)
		}
		return s.updateOpenDocument(uri, doc)
	case "textDocument/didChange":
		if doc, found := s.docs[uri]; found {
			source := doc.Source
			for _, change := range params.ContentChanges {
				if change.Range == nil {
					source = change.Text
				} else {
					source = editor.Apply(source, editor.Edit{Range: *change.Range, NewText: change.Text})
				}
			}
			if source != doc.Source {
				if s.memberSession.Matches(uri, source) {
					doc.Document = editor.ParseDocument(uri, source)
					doc.dirty = true
				} else {
					s.memberSession.Clear()
					doc = s.analyzeDocument(uri, source, params.TextDocument.Version)
				}
			}
			doc.version = params.TextDocument.Version
			return s.updateOpenDocument(uri, doc)
		}
	case "textDocument/didClose":
		s.memberSession.Clear()
		delete(s.docs, uri)
		s.invalidateImporters(uri)
		s.documentURIs = slices.DeleteFunc(s.documentURIs, func(openURI string) bool { return openURI == uri })
		return s.sendClientRequest("workspace/diagnostic/refresh", nil)
	}
	return nil
}

func (s *server) openProgram(path string) (*syntax.Program, bool) {
	document, found := s.docs[editor.URI(path)]
	if !found {
		return nil, false
	}
	return document.Program, true
}

// A change of import bindings can replace an entire transitive graph. Keep
// dependency tracking and the resolver alive for exactly the same edits.
func importStatements(doc *editor.Document) []string {
	var imports []string
	if doc != nil && doc.Program != nil {
		for _, node := range doc.Program.Body {
			if decl, ok := node.(*syntax.Import); ok {
				imports = append(imports, doc.Source[decl.Range.Start.Offset:decl.Range.End.Offset])
			}
		}
	}
	return imports
}

func (s *server) analyzeDocument(uri, source string, version int) openDocument {
	doc := openDocument{Document: editor.ParseDocument(uri, source), version: version}
	if s.imports.Watched {
		previous := s.docs[uri]
		if previous.declarations != nil && slices.Equal(importStatements(previous.Document), importStatements(doc.Document)) {
			doc.declarations = previous.declarations
			doc.dependencies = previous.dependencies
		} else {
			doc.declarations = new(modulegraph.EditorDeclarations)
		}
	}
	if doc.dependencies == nil {
		doc.dependencies = make(map[string]bool)
	}
	dependencies := doc.dependencies
	doc.AnalyzeWithDeclarations(doc.declarations, func(path string) (*syntax.Program, bool) {
		// Track disk reads as well so opening an edited dependency supersedes them.
		dependencies[editor.URI(path)] = true
		return s.openProgram(path)
	})
	return doc
}

// Leave the parsed document available to openProgram. Only rebuild a consumer
// when queried, even if its dependencies changed several times in one burst.
func (s *server) invalidateImporters(uri string) {
	delete(s.artifacts, uri)
	for importer, doc := range s.docs {
		if importer != uri && doc.dependencies[uri] {
			doc.declarations = nil
			doc.dirty = true
			s.docs[importer] = doc
			delete(s.artifacts, importer)
		}
	}
}

func (s *server) currentDocument(uri string) openDocument {
	doc := s.docs[uri]
	if doc.dirty {
		doc = s.analyzeDocument(uri, doc.Source, doc.version)
		s.docs[uri] = doc
	}
	return doc
}

func (s *server) updateOpenDocument(uri string, doc openDocument) error {
	if previous, found := s.docs[uri]; !found || previous.Source != doc.Source {
		s.invalidateImporters(uri)
	} else {
		delete(s.artifacts, uri)
	}
	s.docs[uri] = doc
	if err := s.sendClientRequest("workspace/diagnostic/refresh", nil); err != nil {
		return err
	}
	return s.send("vexa/autoAwaitDecorations/refresh", map[string]any{"uri": uri, "version": doc.version})
}

func (s *server) initialize(request jsonrpc.Request) jsonrpc.Response {
	started := time.Now()
	var params struct {
		RootURI               string
		RootPath              string
		WorkspaceFolders      []textDocument
		InitializationOptions struct {
			WorkspaceFileWatcher       bool
			EnableLspTimings           bool
			EnableLspTimingCacheEvents bool
			EnableReferenceCodeLens    bool
			EnableInlayHintsParameters *bool
			EnableInlayHintsTypes      *bool
		}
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

	if params.InitializationOptions.WorkspaceFileWatcher {
		s.memberSession = new(editor.MemberSession)
		s.imports.Watched = true
	}
	s.timings = params.InitializationOptions.EnableLspTimings
	s.timingCacheEvents = s.timings && params.InitializationOptions.EnableLspTimingCacheEvents
	defer s.logOperationTiming("initialize", started)

	s.referenceCodeLens = params.InitializationOptions.EnableReferenceCodeLens
	s.inlayParameters = params.InitializationOptions.EnableInlayHintsParameters == nil ||
		*params.InitializationOptions.EnableInlayHintsParameters
	s.inlayTypes = params.InitializationOptions.EnableInlayHintsTypes == nil ||
		*params.InitializationOptions.EnableInlayHintsTypes

	capabilities := map[string]any{
		"textDocumentSync":           2,
		"definitionProvider":         true,
		"implementationProvider":     true,
		"codeActionProvider":         map[string]bool{"resolveProvider": false},
		"declarationProvider":        true,
		"completionProvider":         map[string]any{"resolveProvider": false, "triggerCharacters": []string{".", "@", ":", "$", "#", "/", " ", ",", "<"}},
		"diagnosticProvider":         map[string]bool{"interFileDependencies": true, "workspaceDiagnostics": true},
		"documentHighlightProvider":  true,
		"linkedEditingRangeProvider": true,
		"foldingRangeProvider":       true,
		"selectionRangeProvider":     true,
		"semanticTokensProvider": map[string]any{
			"legend": editor.SemanticTokenLegend(), "full": true, "range": true,
		},
		"callHierarchyProvider":           true,
		"inlayHintProvider":               true,
		"documentSymbolProvider":          true,
		"documentFormattingProvider":      true,
		"documentRangeFormattingProvider": true,
		"documentOnTypeFormattingProvider": map[string]any{
			"firstTriggerCharacter": "\n", "moreTriggerCharacter": []string{"}", ">"},
		},
		"typeDefinitionProvider":  true,
		"hoverProvider":           true,
		"referencesProvider":      true,
		"renameProvider":          map[string]bool{"prepareProvider": true},
		"signatureHelpProvider":   map[string][]string{"triggerCharacters": {"(", ","}, "retriggerCharacters": {","}},
		"workspaceSymbolProvider": true,
		"executeCommandProvider":  map[string][]string{"commands": {editor.RefreshDiagnosticsCommand, editor.InstallDependenciesCommand}},
	}
	if s.referenceCodeLens {
		capabilities["codeLensProvider"] = map[string]bool{"resolveProvider": false}
	}
	return request.Reply(map[string]any{
		"serverInfo":   map[string]string{"name": "VexaScript", "version": vexascript.Version},
		"capabilities": capabilities,
	})
}

func (s *server) request(request jsonrpc.Request) jsonrpc.Response {
	if s.timings {
		defer s.logOperationTiming(request.Method, time.Now())
	}
	if s.shutdown {
		return request.Fail(-32600, "Server has shut down")
	}
	switch request.Method {
	case "initialize":
		return s.initialize(request)
	case "shutdown":
		s.shutdown = true
		return request.Reply(nil)
	case "workspace/diagnostic":
		return request.Reply(s.workspaceDiagnostics())
	case "workspace/executeCommand":
		return s.executeCommand(request)
	case "codeAction/resolve":
		return request.Reply(resolveCodeAction(request.Params))
	case "vexa/autoAwaitDecorations":
		var params struct {
			TextDocument textDocument
			Range        *editor.Range
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			return request.Fail(-32602, err.Error())
		}
		return request.Reply(s.currentDocument(params.TextDocument.URI).AutoAwaitDecorations(params.Range))
	}
	var params struct {
		TextDocument textDocument
		Position     editor.Position
		Range        editor.Range
		Item         editor.CallHierarchyItem
		Ch           string
		Text         *string
		Positions    []editor.Position
		Query        string
		NewName      string
		Context      struct {
			IncludeDeclaration bool
			Diagnostics        []editor.ActionDiagnostic
			TriggerCharacter   string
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
	switch request.Method {
	case "callHierarchy/incomingCalls":
		return request.Reply(s.currentDocument(params.Item.URI).IncomingCalls(params.Item))
	case "callHierarchy/outgoingCalls":
		return request.Reply(s.currentDocument(params.Item.URI).OutgoingCalls(params.Item))
	case "vexa/onTypeFormatting", "textDocument/onTypeFormatting":
		if request.Method == "vexa/onTypeFormatting" && params.Text != nil {
			return request.Reply(editor.OnTypeFormatting(*params.Text, params.Position, params.Ch))
		}
		if open := s.docs[params.TextDocument.URI]; open.Document != nil {
			return request.Reply(editor.OnTypeFormatting(open.Source, params.Position, params.Ch))
		}
		return request.Reply([]editor.Edit{})
	}
	if !strings.HasPrefix(request.Method, "textDocument/") {
		return request.Fail(-32601, "Method not found")
	}
	if request.Method == "textDocument/completion" && params.Context.TriggerCharacter != " " {
		if items, ok := s.memberSession.Filter(s.docs[params.TextDocument.URI].Document, params.Position); ok {
			return request.Reply(items)
		}
	}
	open := s.currentDocument(params.TextDocument.URI)
	if open.Document != nil {
		switch request.Method {
		case "textDocument/diagnostic", "textDocument/hover", "textDocument/completion", "textDocument/signatureHelp",
			"textDocument/definition", "textDocument/declaration", "textDocument/typeDefinition", "textDocument/implementation",
			"textDocument/references", "textDocument/prepareRename", "textDocument/rename":
			s.documentArtifacts(params.TextDocument.URI).analysisResolved = true
		}
	}
	switch request.Method {
	case "textDocument/codeAction":
		actions := open.CharacterLiteralActions(params.Context.Diagnostics)
		actions = append(actions, open.InitializationActions(params.Context.Diagnostics)...)
		actions = append(actions, open.DependencyActions(params.Context.Diagnostics)...)
		actions = append(actions, open.CodeActions(params.Range.Start)...)
		actions = append(actions, open.NullableAccessActions(params.Context.Diagnostics)...)
		actions = append(actions, open.UnusedImportActions(params.Context.Diagnostics)...)
		actions = append(actions, s.workspace().AutoImportActions(open.Document, params.Context.Diagnostics)...)
		actions = append(actions, open.CallActions(params.Context.Diagnostics)...)
		actions = append(actions, open.AbstractMemberActions(params.Context.Diagnostics)...)
		actions = append(actions, open.DuplicateFieldActions(params.Range.Start, params.Context.Diagnostics)...)
		actions = append(actions, s.workspace().CreateMemberActions(open.Document, params.Context.Diagnostics)...)
		actions = append(actions, s.workspace().TypeActions(open.Document, params.Context.Diagnostics)...)
		actions = append(actions, open.InterfaceMemberActions(params.Context.Diagnostics)...)
		return request.Reply(append(actions, open.OverrideModifierActions(params.Context.Diagnostics)...))
	case "textDocument/prepareCallHierarchy":
		return request.Reply(open.PrepareCallHierarchy(params.Position))
	case "textDocument/codeLens":
		if !s.referenceCodeLens {
			return request.Reply([]editor.CodeLens{})
		}
		return request.Reply(open.ReferenceCodeLenses())
	case "textDocument/semanticTokens/full":
		return request.Reply(s.semanticTokens(params.TextDocument.URI, open, nil))
	case "textDocument/semanticTokens/range":
		return request.Reply(s.semanticTokens(params.TextDocument.URI, open, &params.Range))
	case "textDocument/inlayHint":
		return request.Reply(open.InlayHints(params.Range, s.inlayTypes, s.inlayParameters))
	case "textDocument/rangeFormatting":
		if open.Document == nil {
			return request.Reply([]editor.Edit{})
		}
		edits, err := open.FormatRange(params.Range)
		if err != nil {
			return request.Fail(-32603, err.Error())
		}
		return request.Reply(edits)
	case "textDocument/typeDefinition":
		if open.Document == nil {
			return request.Reply(nil)
		}
		return request.Reply(s.workspace().Definition(open.Document, params.Position, false))
	case "textDocument/implementation":
		return request.Reply(s.workspace().Implementations(open.Document, params.Position))
	case "textDocument/diagnostic":
		return request.Reply(s.documentReport(params.TextDocument.URI, open))
	case "textDocument/documentHighlight":
		return request.Reply(documentHighlights(open.Document, params.Position))
	case "textDocument/completion":
		return request.Reply(s.workspace().CompletionsWithSession(open.Document, params.Position, params.Context.TriggerCharacter, s.memberSession))
	case "textDocument/foldingRange":
		return request.Reply(open.FoldingRanges())
	case "textDocument/selectionRange":
		return request.Reply(open.SelectionRanges(params.Positions))
	case "textDocument/linkedEditingRange":
		return request.Reply(linkedEditingRanges(open.Document, params.Position))
	}
	doc := open.Document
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
		return request.Reply(s.workspace().Hover(doc, params.Position))
	case "textDocument/formatting":
		edits, err := doc.Format()
		if err != nil {
			return request.Fail(-32603, err.Error())
		}
		return request.Reply(edits)
	case "textDocument/definition", "textDocument/declaration":
		return request.Reply(s.workspace().Definition(doc, params.Position, request.Method == "textDocument/definition"))
	case "textDocument/references":
		return request.Reply(s.workspace().References(doc, params.Position, params.Context.IncludeDeclaration))
	case "textDocument/signatureHelp":
		return request.Reply(s.workspace().SignatureHelp(doc, params.Position))
	case "textDocument/prepareRename":
		if open.Document == nil {
			return request.Reply(nil)
		}
		return request.Reply(doc.PrepareRename(params.Position))
	case "textDocument/rename":
		edit, err := s.workspace().Rename(doc, params.Position, params.NewName)
		if err != nil {
			return request.Fail(-32603, "Request textDocument/rename failed with message: "+err.Error())
		}
		return request.Reply(edit)
	default:
		return request.Fail(-32601, "Method not found")
	}
}
