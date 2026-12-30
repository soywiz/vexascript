package analysis

import (
	"strconv"
	"strings"
)

func isNullishType(name string) bool {
	return name == "null" || name == "undefined" || name == "void"
}

func nullishUnion(name string) bool {
	if strings.HasSuffix(name, "?") && !strings.ContainsRune(name, '|') {
		return true
	}
	options := splitTypeList(name, '|')
	if len(options) < 2 {
		return false
	}
	for _, option := range options {
		if isNullishType(option) {
			return true
		}
	}
	return false
}

func keepsNonNullish(member string) bool {
	return !isNullishType(member)
}

func isNumberType(t string) bool { return t == "int" || t == "number" }

func primitiveType(name string) string {
	switch name {
	case "int", "number", "long", "bigint", "string", "boolean", "void", "null", "undefined", "unknown", "never":
		return name
	}
	value, _ := literalPrimitive(name)
	return value
}

func literalPrimitive(name string) (string, bool) {
	if _, err := strconv.Unquote(name); err == nil {
		return "string", true
	}
	if name == "true" || name == "false" {
		return "boolean", true
	}
	if _, err := strconv.ParseFloat(name, 64); err == nil {
		return "number", true
	}
	return "", false
}
