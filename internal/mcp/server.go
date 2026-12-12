// Package mcp serves VexaScript navigation over newline-delimited JSON-RPC.
package mcp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/jsonrpc"
)

type serverInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type initialization struct {
	ProtocolVersion string         `json:"protocolVersion"`
	Capabilities    map[string]any `json:"capabilities"`
	ServerInfo      serverInfo     `json:"serverInfo"`
}

type content struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type textResult struct {
	Content []content `json:"content"`
}

func Serve(in io.Reader, out io.Writer, root string) error {
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 4096), 32<<20)
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if line == "" {
			continue
		}
		var req jsonrpc.Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			return err
		}
		if req.Notification() {
			continue
		}
		if err := encoder.Encode(handle(req, root)); err != nil {
			return err
		}
	}
	return lines.Err()
}

func handle(req jsonrpc.Request, root string) jsonrpc.Response {
	switch req.Method {
	case "initialize":
		return req.Reply(initialization{"2024-11-05", map[string]any{"tools": map[string]any{}}, serverInfo{"vexa", vexascript.Version}})
	case "tools/list":
		return req.Reply(map[string]json.RawMessage{"tools": vexascript.MCPTools})
	case "tools/call":
		var params struct {
			Name      string
			Arguments map[string]json.RawMessage
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || params.Name == "" {
			return req.Fail(-32000, `Expected string argument "name"`)
		}
		value, err := callTool(root, params.Name, params.Arguments)
		if err != nil {
			return req.Fail(-32000, err.Error())
		}
		payload, err := jsonrpc.Encode(value, "  ")
		if err != nil {
			return req.Fail(-32000, err.Error())
		}
		return req.Reply(textResult{[]content{{"text", string(payload)}}})
	default:
		method := req.Method
		if method == "" {
			method = "<missing>"
		}
		return req.Fail(-32601, "Method not found: "+method)
	}
}

func option[T any](args map[string]json.RawMessage, name string, fallback T) T {
	value := fallback
	if err := json.Unmarshal(args[name], &value); err != nil {
		return fallback
	}
	return value
}

func location(root, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(root, path)
}

func callTool(root, name string, args map[string]json.RawMessage) (any, error) {
	switch name {
	case "vexa_workspace_symbols":
		dir := location(root, option(args, "root", ""))
		return editor.WorkspaceSymbols(dir, option(args, "query", "")), nil
	case "vexa_document_symbols", "vexa_hover", "vexa_definition", "vexa_references", "vexa_signature_help", "vexa_rename":
	default:
		return nil, fmt.Errorf("Unknown MCP tool %q", name)
	}

	file := option(args, "file", "")
	if file == "" {
		return nil, fmt.Errorf(`Expected string argument "file"`)
	}
	path := location(root, file)
	doc, err := editor.FromDisk(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("ENOENT: no such file or directory, open '%s'", filepath.ToSlash(path))
		}
		return nil, err
	}
	if name == "vexa_document_symbols" {
		return doc.Symbols(), nil
	}
	for _, coordinate := range []string{"line", "character"} {
		if option(args, coordinate, -1) < 0 {
			return nil, fmt.Errorf("Expected non-negative integer argument %q", coordinate)
		}
	}
	p := editor.Position{Line: option(args, "line", -1), Character: option(args, "character", -1)}
	switch name {
	case "vexa_hover":
		return doc.Hover(p), nil
	case "vexa_definition":
		return doc.Definition(p), nil
	case "vexa_references":
		return doc.References(p, option(args, "includeDeclaration", true)), nil
	case "vexa_signature_help":
		return doc.SignatureHelp(p), nil
	default:
		return rename(path, doc, p, args)
	}
}

func rename(path string, doc *editor.Document, p editor.Position, args map[string]json.RawMessage) (any, error) {
	newName := option(args, "newName", "")
	if newName == "" {
		return nil, fmt.Errorf(`Expected string argument "newName"`)
	}
	edit, err := doc.Rename(p, newName)
	if err != nil {
		return nil, err
	}
	result := struct {
		Edit         *editor.WorkspaceEdit `json:"edit"`
		ChangedFiles []string              `json:"changedFiles,omitempty"`
	}{Edit: edit}
	if edit != nil && option(args, "apply", false) {
		updated := doc.Source
		edits := edit.Changes[doc.URI]
		for i := len(edits) - 1; i >= 0; i-- {
			updated = editor.Apply(updated, edits[i])
		}
		if err := os.WriteFile(path, []byte(updated), 0o666); err != nil {
			return nil, err
		}
		result.ChangedFiles = []string{filepath.ToSlash(path)}
	}
	return result, nil
}
