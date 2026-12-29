// Package mcp serves VexaScript navigation over newline-delimited JSON-RPC.
package mcp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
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
		var message struct {
			jsonrpc.Request
			Method *string `json:"method"`
		}
		if err := json.Unmarshal([]byte(line), &message); err != nil {
			return err
		}
		req := message.Request
		req.Method = "<missing>"
		if message.Method != nil {
			req.Method = *message.Method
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
			Arguments json.RawMessage
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || params.Name == "" {
			return req.Fail(-32000, `Expected string argument "name"`)
		}
		var args map[string]json.RawMessage
		_ = json.Unmarshal(params.Arguments, &args)
		value, err := callTool(root, params.Name, args)
		if err != nil {
			return req.Fail(-32000, err.Error())
		}
		payload, err := jsonrpc.Encode(value, "  ")
		if err != nil {
			return req.Fail(-32000, err.Error())
		}
		return req.Reply(textResult{[]content{{"text", string(payload)}}})
	default:
		return req.Fail(-32601, "Method not found: "+req.Method)
	}
}

func option[T any](args map[string]json.RawMessage, name string, fallback T) T {
	value := fallback
	if err := json.Unmarshal(args[name], &value); err != nil {
		return fallback
	}
	return value
}

func coordinate(args map[string]json.RawMessage, name string) (int, error) {
	number := option(args, name, (*float64)(nil))
	if number == nil || *number < 0 || math.Trunc(*number) != *number {
		return 0, fmt.Errorf("Expected non-negative integer argument %q", name)
	}
	maximum := int(^uint(0) >> 1)
	if *number >= float64(maximum) {
		return maximum, nil
	}
	return int(*number), nil
}

func location(root, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(root, path)
}

func callTool(root, name string, args map[string]json.RawMessage) (any, error) {
	workspaceRoot := location(root, option(args, "root", ""))
	switch name {
	case "vexa_workspace_symbols":
		return editor.WorkspaceSymbols(workspaceRoot, option(args, "query", "")), nil
	case "vexa_document_symbols", "vexa_hover", "vexa_definition", "vexa_references", "vexa_signature_help", "vexa_rename":
	default:
		return nil, fmt.Errorf(`Unknown MCP tool "%s"`, name)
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
	line, err := coordinate(args, "line")
	if err != nil {
		return nil, err
	}
	character, err := coordinate(args, "character")
	if err != nil {
		return nil, err
	}
	p := editor.Position{Line: line, Character: character}
	workspace := editor.Workspace{Roots: []string{workspaceRoot}}
	switch name {
	case "vexa_hover":
		return doc.Hover(p), nil
	case "vexa_definition":
		return workspace.SymbolDefinition(doc, p), nil
	case "vexa_references":
		return workspace.References(doc, p, option(args, "includeDeclaration", true)), nil
	case "vexa_signature_help":
		return workspace.SignatureHelp(doc, p), nil
	default:
		return rename(workspace, doc, p, args)
	}
}

func rename(workspace editor.Workspace, doc *editor.Document, p editor.Position, args map[string]json.RawMessage) (any, error) {
	newName := option(args, "newName", "")
	if newName == "" {
		return nil, fmt.Errorf(`Expected string argument "newName"`)
	}
	edit, err := workspace.Rename(doc, p, newName)
	if err != nil {
		return nil, err
	}
	result := struct {
		Edit         *orderedWorkspaceEdit `json:"edit"`
		ChangedFiles []string              `json:"changedFiles,omitempty"`
	}{Edit: (*orderedWorkspaceEdit)(edit)}
	if edit != nil && option(args, "apply", false) {
		result.ChangedFiles, err = applyWorkspaceEdit(edit)
		if err != nil {
			return nil, err
		}
	}
	return result, nil
}
