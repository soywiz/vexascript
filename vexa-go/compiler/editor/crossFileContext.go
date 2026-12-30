package editor

import (
	"iter"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func FromDisk(path string) (*Document, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Open(URI(path), string(raw)), nil
}

func URI(path string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path}
	uri.RawPath = strings.ReplaceAll(uri.EscapedPath(), "@", "%40")
	return uri.String()
}

func FilePath(uri string) (string, bool) {
	parsed, err := url.Parse(uri)
	if err != nil || parsed.Scheme != "file" || parsed.Host != "" && parsed.Host != "localhost" {
		return "", false
	}
	path := filepath.FromSlash(parsed.Path)
	if len(path) >= 3 && path[0] == filepath.Separator && path[2] == ':' {
		path = path[1:]
	}
	return path, filepath.IsAbs(path)
}

func (doc *Document) namedReexports(runtimeOnly bool) iter.Seq2[string, *syntax.ExportBinding] {
	return func(yield func(string, *syntax.ExportBinding) bool) {
		if doc == nil || doc.Program == nil {
			return
		}
		for _, statement := range doc.Program.Body {
			decl, ok := statement.(*syntax.Export)
			if !ok || decl.From == nil || decl.Specifiers == nil || runtimeOnly && decl.TypeOnly {
				continue
			}
			for _, spec := range *decl.Specifiers {
				if runtimeOnly && spec.TypeOnly {
					continue
				}
				if !yield(decl.Path(), spec) {
					return
				}
			}
		}
	}
}
