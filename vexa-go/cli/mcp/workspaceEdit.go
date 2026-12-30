package mcp

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
)

type orderedWorkspaceEdit editor.WorkspaceEdit

// MarshalJSON keeps declaration and reference order in the MCP text response.
func (edit orderedWorkspaceEdit) MarshalJSON() ([]byte, error) {
	var contents strings.Builder
	contents.WriteString(`{"changes":{`)
	for index, uri := range edit.Order {
		if index > 0 {
			contents.WriteByte(',')
		}
		key, err := jsonrpc.Encode(uri, "")
		if err != nil {
			return nil, err
		}
		edits, err := jsonrpc.Encode(edit.Changes[uri], "")
		if err != nil {
			return nil, err
		}
		contents.Write(key)
		contents.WriteByte(':')
		contents.Write(edits)
	}
	contents.WriteString("}}")
	return []byte(contents.String()), nil
}

type fileEdit struct {
	path     string
	physical string
	original string
	updated  string
	mode     os.FileMode
}

func applyWorkspaceEdit(edit *editor.WorkspaceEdit) ([]string, error) {
	files := make([]fileEdit, 0, len(edit.Order))
	for _, uri := range edit.Order {
		path, ok := editor.FilePath(uri)
		if !ok || len(edit.Changes[uri]) == 0 {
			continue
		}
		physical, err := filepath.EvalSymlinks(path)
		if err != nil {
			return nil, err
		}
		info, err := os.Stat(physical)
		if err != nil {
			return nil, err
		}
		contents, err := os.ReadFile(physical)
		if err != nil {
			return nil, err
		}
		original := string(contents)
		updated := original
		edits := slices.Clone(edit.Changes[uri])
		slices.SortStableFunc(edits, func(a, b editor.Edit) int {
			return cmp.Or(cmp.Compare(a.Range.Start.Line, b.Range.Start.Line), cmp.Compare(a.Range.Start.Character, b.Range.Start.Character))
		})
		for i := len(edits) - 1; i >= 0; i-- {
			updated = editor.Apply(updated, edits[i])
		}
		files = append(files, fileEdit{path, physical, original, updated, info.Mode().Perm()})
	}
	paths := make([]string, 0, len(files))
	for i, file := range files {
		if err := writeEditedFile(file.physical, file.original, file.updated, file.mode); err != nil {
			for j := i - 1; j >= 0; j-- {
				saved := files[j]
				err = errors.Join(err, writeEditedFile(saved.physical, saved.updated, saved.original, saved.mode))
			}
			return nil, err
		}
		paths = append(paths, filepath.ToSlash(file.path))
	}
	return paths, nil
}

func writeEditedFile(path, original, updated string, mode os.FileMode) error {
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".vexa-edit-*")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	if _, err := temporary.WriteString(updated); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Chmod(mode); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	current, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if string(current) != original {
		return fmt.Errorf("%s changed while applying the rename", path)
	}
	return os.Rename(temporary.Name(), path)
}
