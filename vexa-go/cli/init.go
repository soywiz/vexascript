package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/soywiz/vexascript"
)

func initializeProject(args []string, stdout io.Writer) error {
	inputs, _, err := parseOptions(args, nil)
	if err != nil {
		return err
	}
	if len(inputs) > 1 {
		return errors.New("Expected at most one project directory")
	}
	directory := "."
	if len(inputs) > 0 && inputs[0] != "" {
		directory = inputs[0]
	}
	if err := os.MkdirAll(directory, 0755); err != nil {
		return err
	}
	names := []string{"main.vx", "main.test.vx", "vexascript.json"}
	// Preflight even dangling symlinks before creating the first file.
	for _, name := range names {
		_, err := os.Lstat(filepath.Join(directory, name))
		if err == nil {
			return fmt.Errorf("Cannot initialize project: '%s' already exists", name)
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	for _, name := range names {
		source, err := vexascript.Starter.ReadFile("shared/starter/" + name + ".txt")
		if err != nil {
			return err
		}
		file, err := os.OpenFile(filepath.Join(directory, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0666)
		if err != nil {
			return err
		}
		_, err = file.Write(source)
		closeErr := file.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	_, err = fmt.Fprintln(stdout, "Created main.vx, main.test.vx and vexascript.json")
	return err
}
