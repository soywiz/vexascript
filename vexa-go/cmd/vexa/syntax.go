package main

import (
	"fmt"
	"io"
	"strings"

	"github.com/soywiz/vexascript/vexa-ts/compiler/syntax-assets"
)

func printSyntax(args []string, stdout io.Writer) error {
	aliases := []struct {
		flag   string
		target string
	}{
		{"--monaco", "monaco"},
		{"--monaco-language", "monaco-language"},
		{"--monaco-configuration", "monaco-configuration"},
		{"--vscode", "vscode-grammar"},
		{"--vscode-grammar", "vscode-grammar"},
		{"--vscode-configuration", "vscode-configuration"},
		{"--codemirror", "codemirror-legacy"},
		{"--textmate", "textmate"},
	}
	options := []option{{flag: "--target", takesValue: true}}
	for _, alias := range aliases {
		options = append(options, option{flag: alias.flag})
	}
	_, values, err := parseOptions(args, options)
	if err != nil {
		return err
	}
	var targets []string
	for _, alias := range aliases {
		if values[alias.flag] == "true" {
			targets = append(targets, alias.target)
		}
	}
	if target, present := values["--target"]; present {
		targets = append(targets, target)
	}
	switch len(targets) {
	case 0:
		targets = append(targets, "monaco")
	case 1:
	default:
		return fmt.Errorf("Syntax output expects exactly one target. Supported targets: %s", strings.Join(syntaxassets.Targets, ", "))
	}
	output, err := syntaxassets.Render(targets[0])
	if err != nil {
		return err
	}
	_, err = stdout.Write(output)
	return err
}
