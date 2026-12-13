package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
)

var boxedMembers = sync.OnceValue(func() map[string]map[string]bool {
	boxes := make(map[string]map[string]bool)
	for _, name := range []string{"Object", "Number", "String", "Boolean", "BigInt", "Symbol"} {
		boxes[name] = make(map[string]bool)
	}
	var members map[string]bool
	for line := range strings.SplitSeq(vexascript.ECMAScriptDeclarations, "\n") {
		if header, ok := strings.CutPrefix(line, "interface "); ok {
			members = boxes[declarationWord(header)]
			continue
		}
		if strings.HasPrefix(line, "}") {
			members = nil
		}
		if members == nil {
			continue
		}
		member := strings.TrimSpace(line)
		member = strings.TrimPrefix(member, "readonly ")
		if member == "" || strings.ContainsRune("/*[(", rune(member[0])) {
			continue
		}
		name := declarationWord(member)
		if typeIdentifier(name) {
			members[name] = true
		}
	}
	return boxes
})

func missingPrimitiveMember(receiver, name string) bool {
	boxes := boxedMembers()
	if boxes["Object"][name] {
		return false
	}
	missing := false
	for _, member := range splitTypeList(receiver, '|') {
		var box string
		switch primitiveType(member) {
		case "int", "number":
			box = "Number"
		case "bigint", "long":
			box = "BigInt"
		case "string":
			box = "String"
		case "boolean":
			box = "Boolean"
		default:
			if member == "symbol" {
				box = "Symbol"
			} else {
				return false
			}
		}
		missing = missing || !boxes[box][name]
	}
	return missing
}
