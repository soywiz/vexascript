package modulegraph

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func isTextAsset(specifier, path string) bool {
	extension := filepath.Ext(path)
	return strings.HasSuffix(specifier, "?text") || strings.EqualFold(extension, ".txt") || strings.EqualFold(extension, ".css")
}

func isAsset(specifier, path string) bool {
	return isTextAsset(specifier, path) || strings.EqualFold(filepath.Ext(path), ".json")
}

type jsonMember struct {
	name       string
	start, end int
	value      jsonAssetValue
}

type jsonAssetValue struct {
	typeName string
	fields   []jsonMember
	elements []jsonAssetValue
}

func parseJSONAsset(source []byte) (jsonAssetValue, bool) {
	if !json.Valid(source) {
		return jsonAssetValue{}, false
	}
	decoder := json.NewDecoder(bytes.NewReader(source))
	decoder.UseNumber()
	return readJSONAssetValue(decoder, source), true
}

func readJSONAssetValue(decoder *json.Decoder, source []byte) jsonAssetValue {
	token, _ := decoder.Token()
	switch token := token.(type) {
	case json.Delim:
		var result jsonAssetValue
		if token == '{' {
			var fields []string
			for decoder.More() {
				start := int(decoder.InputOffset())
				key, _ := decoder.Token()
				name := key.(string)
				end := int(decoder.InputOffset())
				start += bytes.IndexByte(source[start:end], '"') + 1
				value := readJSONAssetValue(decoder, source)
				fields = append(fields, strconv.Quote(name)+": "+value.typeName)
				result.fields = append(result.fields, jsonMember{name, start, end - 1, value})
			}
			result.typeName = "{ " + strings.Join(fields, ", ") + " }"
		} else {
			var items []string
			for decoder.More() {
				value := readJSONAssetValue(decoder, source)
				result.elements = append(result.elements, value)
				if !slices.Contains(items, value.typeName) {
					items = append(items, value.typeName)
				}
			}
			switch len(items) {
			case 0:
				result.typeName = "unknown[]"
			case 1:
				result.typeName = items[0] + "[]"
			default:
				result.typeName = "(" + strings.Join(items, " | ") + ")[]"
			}
		}
		_, _ = decoder.Token()
		return result
	case string:
		return jsonAssetValue{typeName: "string"}
	case json.Number:
		return jsonAssetValue{typeName: "number"}
	case bool:
		return jsonAssetValue{typeName: "boolean"}
	default:
		return jsonAssetValue{typeName: "null"}
	}
}

func (value jsonAssetValue) member(path []string) (jsonMember, bool) {
	for _, field := range value.fields {
		if field.name == path[0] {
			if len(path) == 1 {
				return field, true
			}
			if result, found := field.value.member(path[1:]); found {
				return result, true
			}
		}
	}
	for _, element := range value.elements {
		if result, found := element.member(path); found {
			return result, true
		}
	}
	return jsonMember{}, false
}

func loadAsset(specifier, path string) (jsonAssetValue, bool) {
	if isTextAsset(specifier, path) {
		return jsonAssetValue{typeName: "string"}, true
	}
	source, err := os.ReadFile(path)
	if err != nil {
		return jsonAssetValue{}, false
	}
	return parseJSONAsset(source)
}

func (value jsonAssetValue) exportedField(name string) (jsonMember, bool) {
	// JSON.parse keeps the last value when a key is repeated.
	for i := len(value.fields) - 1; i >= 0; i-- {
		if field := value.fields[i]; field.name == name {
			return field, true
		}
	}
	return jsonMember{}, false
}

func bindAssetImports(decl *syntax.Import, path string, values map[string]analysis.ImportedType) {
	if decl.TypeOnly {
		return
	}
	asset, ok := loadAsset(decl.Path(), path)
	if !ok {
		return
	}
	for _, name := range []*syntax.Identifier{decl.DefaultImport, decl.NamespaceImport} {
		if name != nil {
			values[name.Name] = analysis.ImportedType{Type: asset.typeName}
		}
	}
	for _, binding := range decl.Specifiers {
		if binding.TypeOnly {
			continue
		}
		if field, ok := asset.exportedField(binding.Imported.Name); ok {
			values[binding.BoundName().Name] = analysis.ImportedType{Type: field.value.typeName}
		}
	}
}

// JSONPropertyLocation returns the byte span of a key in an imported JSON asset.
func JSONPropertyLocation(path string, properties []string) ([]byte, int, int, bool) {
	if !strings.EqualFold(filepath.Ext(path), ".json") || len(properties) == 0 {
		return nil, 0, 0, false
	}
	source, err := os.ReadFile(path)
	if err != nil {
		return nil, 0, 0, false
	}
	value, ok := parseJSONAsset(source)
	if !ok {
		return nil, 0, 0, false
	}
	member, found := value.member(properties)
	return source, member.start, member.end, found
}
