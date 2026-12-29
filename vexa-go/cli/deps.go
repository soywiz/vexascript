package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
)

func ensureRuntimeDependencies(source string, stdout, stderr io.Writer) error {
	dir, dependencies := project.RuntimeDependencies(filepath.Dir(source))
	var missing []string
	for _, dependency := range dependencies {
		if _, err := os.Stat(filepath.Join(dir, "node_modules", dependency.Name)); err == nil {
			continue
		}
		spec := dependency.Name
		if dependency.Version != "" && dependency.Version != "*" {
			spec += "@" + dependency.Version
		}
		missing = append(missing, spec)
	}
	if len(missing) == 0 {
		return nil
	}
	manager, action := "npm", "install"
	if _, err := os.Stat(filepath.Join(dir, "pnpm-lock.yaml")); err == nil {
		manager, action = "pnpm", "add"
	}
	fmt.Fprintf(stderr, "Installing dependencies: %s\n", strings.Join(missing, ", "))
	args := append([]string{action}, missing...)
	command := exec.Command(manager, args...)
	command.Dir = dir
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, stdout, stderr
	err := command.Run()
	if errors.Is(err, exec.ErrNotFound) {
		return fmt.Errorf("spawn %s ENOENT", manager)
	}
	var status *exec.ExitError
	if errors.As(err, &status) {
		return fmt.Errorf("%s %s exited with code %d", manager, strings.Join(args, " "), status.ExitCode())
	}
	return err
}
