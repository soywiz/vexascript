// Package lsp serves editor requests over the standard LSP stdio transport.
package lsp

import (
	"bufio"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
)

const maxMessageSize = 32 << 20

func readMessage(reader *bufio.Reader) ([]byte, error) {
	size := -1
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			break
		}
		name, value, ok := strings.Cut(line, ":")
		if ok && strings.EqualFold(name, "Content-Length") {
			size, err = strconv.Atoi(strings.TrimSpace(value))
			if err != nil || size < 0 || size > maxMessageSize {
				return nil, fmt.Errorf("Invalid Content-Length %q", value)
			}
		}
	}
	if size < 0 {
		return nil, fmt.Errorf("Missing Content-Length")
	}
	message := make([]byte, size)
	_, err := io.ReadFull(reader, message)
	return message, err
}

func writeMessage(out io.Writer, value any) error {
	encoded, err := jsonrpc.Encode(value, "")
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(out, "Content-Length: %d\r\n\r\n", len(encoded)); err != nil {
		return err
	}
	_, err = out.Write(encoded)
	return err
}
