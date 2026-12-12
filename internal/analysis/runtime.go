package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
)

type callSignatures struct {
	construct bool
	call      bool
	instance  bool
}

var standardGlobals = sync.OnceValue(func() *scope {
	// Use the checked-in declaration source that feeds the TypeScript compiler.
	// Constructor interface fragments can be merged across its library sections.
	constructors := make(map[string]callSignatures)
	var globalTypes = make(map[string]string)
	currentInterface := ""
	for line := range strings.SplitSeq(vexascript.ECMAScriptDeclarations, "\n") {
		if header, ok := strings.CutPrefix(line, "interface "); ok {
			currentInterface = declarationWord(header)
			continue
		}
		if currentInterface != "" {
			if strings.HasPrefix(line, "}") {
				currentInterface = ""
			} else {
				member := strings.TrimSpace(line)
				signature := constructors[currentInterface]
				if strings.HasPrefix(member, "new ") || strings.HasPrefix(member, "new(") {
					signature.construct = true
					if split := strings.LastIndex(member, "):"); split >= 0 {
						result := declarationWord(strings.TrimSpace(member[split+2:]))
						className := strings.TrimSuffix(currentInterface, "Constructor")
						signature.instance = signature.instance || result == className
					}
				}
				if strings.HasPrefix(member, "(") || strings.HasPrefix(member, "<") {
					signature.call = true
				}
				constructors[currentInterface] = signature
			}
			continue
		}
		if declaration, ok := strings.CutPrefix(line, "declare "); ok {
			kind, declaration, _ := strings.Cut(declaration, " ")
			switch kind {
			case "var", "const":
				name, annotation, _ := strings.Cut(declaration, ":")
				globalTypes[strings.TrimSpace(name)] = declarationWord(strings.TrimSpace(annotation))
			case "function", "namespace", "class":
				globalTypes[declarationWord(declaration)] = ""
			}
		}
	}

	globals := &scope{names: make(map[string]*Binding, len(globalTypes))}
	for name, declared := range globalTypes {
		binding := &Binding{Type: "any"}
		signature := constructors[declared]
		if signature.construct && !signature.call {
			if signature.instance {
				binding.Type = name
			}
			binding.Kind = "class"
		}
		globals.names[name] = binding
	}
	for _, name := range []string{"console", "globalThis", "setTimeout", "clearTimeout", "setInterval", "clearInterval"} {
		globals.names[name] = &Binding{Type: "any"}
	}
	globals.names["int"] = &Binding{Type: "int", Kind: "function"}
	return globals
})

func declarationWord(text string) string {
	end := strings.IndexFunc(text, func(r rune) bool {
		return strings.ContainsRune(" .:;<({\t\r", r)
	})
	if end < 0 {
		return text
	}
	return text[:end]
}
