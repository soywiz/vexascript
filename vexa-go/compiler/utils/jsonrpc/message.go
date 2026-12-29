// Package jsonrpc contains the shared MCP and LSP JSON-RPC message types.
package jsonrpc

import (
	"bytes"
	"encoding/json"
)

type Request struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func (r Request) Notification() bool {
	return len(r.ID) == 0 || bytes.Equal(r.ID, []byte("null"))
}

type Error struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type Response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *Error          `json:"error,omitempty"`
}

func (r Request) Reply(value any) Response {
	result, err := Encode(value, "")
	if err != nil {
		return r.Fail(-32603, err.Error())
	}
	return Response{JSONRPC: "2.0", ID: r.ID, Result: result}
}

func (r Request) Fail(code int, message string) Response {
	return Response{JSONRPC: "2.0", ID: r.ID, Error: &Error{code, message}}
}

func Encode(value any, indent string) ([]byte, error) {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", indent)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(encoded.Bytes(), []byte{'\n'}), nil
}
