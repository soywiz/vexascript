package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/soywiz/vexascript/vexa-go/compiler/formatting"
)

func formatFile(args []string, stdout io.Writer) error {
	inputs, options, err := parseOptions(args, []option{
		{flag: "--write", alias: "-w"},
		{flag: "--out", alias: "-o", takesValue: true},
	})
	if err != nil {
		return err
	}
	if len(inputs) == 0 {
		return errors.New("Missing required argument 'input'")
	}
	path, err := filepath.Abs(inputs[0])
	if err != nil {
		return err
	}
	source, err := readSource(path)
	if err != nil {
		return err
	}
	formatted, err := formatting.Format(string(source))
	if err != nil {
		return err
	}
	formatted += "\n"
	if err := os.WriteFile(path, []byte(formatted), 0o666); err != nil {
		return err
	}
	if output := options["--out"]; output != "" {
		output, err = filepath.Abs(output)
		if err != nil {
			return err
		}
		if err := os.WriteFile(output, []byte(formatted), 0o666); err != nil {
			return err
		}
		_, err = fmt.Fprintf(stdout, "Formatted: %s (and wrote copy to %s)\n", filepath.ToSlash(path), filepath.ToSlash(output))
		return err
	}
	_, err = fmt.Fprintf(stdout, "Formatted: %s\n", filepath.ToSlash(path))
	return err
}
