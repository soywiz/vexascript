package modulegraph

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
)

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

func assetImportType(path string, asText bool) analysis.ImportedType {
	if asText {
		return analysis.ImportedType{Type: "string"}
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".txt":
		return analysis.ImportedType{Type: "string"}
	case ".json":
		if source, err := os.ReadFile(path); err == nil {
			if value, ok := parseJSONAsset(source); ok {
				return analysis.ImportedType{Type: value.typeName}
			}
		}
	}
	return analysis.ImportedType{}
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
