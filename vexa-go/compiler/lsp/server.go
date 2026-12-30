package lsp

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
)

type server struct {
	out          io.Writer
	docs         map[string]openDocument
	documentURIs []string
	roots        []string
	shutdown     bool
	clientSettings
	nextRequest     uint64
	configurationID uint64
	memberSession   *editor.MemberSession
	imports         editor.ImportIndex
	artifacts       map[string]*documentArtifacts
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

func (s *server) sendClientRequest(method string, params any) error {
	s.nextRequest++
	message := map[string]any{"jsonrpc": "2.0", "id": s.nextRequest, "method": method}
	if params != nil {
		message["params"] = params
	}
	return writeMessage(s.out, message)
}
