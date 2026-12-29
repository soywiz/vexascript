package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
)

type typeScriptCheckResult struct {
	elapsed time.Duration
	err     error
}

// TypeScript source is checked with the project's TypeScript compiler. The Go
// pipeline still analyzes it to collect the metadata needed to emit JavaScript.
func startTypeScriptCheck(path string, check bool) <-chan typeScriptCheckResult {
	extension := strings.ToLower(filepath.Ext(path))
	if !check || extension != ".ts" && extension != ".tsx" {
		return nil
	}
	result := make(chan typeScriptCheckResult, 1)
	go func() {
		started := time.Now()
		err := checkTypeScript(path)
		result <- typeScriptCheckResult{time.Since(started), err}
	}()
	return result
}

func checkTypeScript(path string) error {
	sourceDir := filepath.Dir(path)
	_, root := project.NearestCompilerOptions(sourceDir, "package.json")
	if root == "" {
		_, tsconfig := project.NearestCompilerOptions(sourceDir, "tsconfig.json")
		_, vexaConfig := project.NearestCompilerOptions(sourceDir, "vexascript.json")
		if tsconfig != "" || vexaConfig != "" {
			root = sourceDir
		}
	}
	args := []string{"exec", "tsc", "--noEmit", "--pretty", "false"}
	config := filepath.Join(root, "tsconfig.json")
	if info, err := os.Stat(config); root != "" && err == nil && info.Mode().IsRegular() {
		args = append(args, "--project", config)
	} else {
		args = append(args, filepath.ToSlash(path))
	}

	command := exec.Command("pnpm", args...)
	command.Dir = root
	var stdout, stderr bytes.Buffer
	command.Stdout, command.Stderr = &stdout, &stderr
	if err := command.Run(); err != nil {
		var diagnostics []string
		for _, output := range []string{stdout.String(), stderr.String()} {
			if message := strings.TrimSpace(output); message != "" {
				diagnostics = append(diagnostics, message)
			}
		}
		if len(diagnostics) > 0 {
			return errors.New("TypeScript semantic analysis failed:\n" + strings.Join(diagnostics, "\n"))
		}
		if _, exited := err.(*exec.ExitError); exited {
			return errors.New("TypeScript semantic analysis failed")
		}
		return fmt.Errorf("TypeScript semantic analysis failed: %w", err)
	}
	return nil
}
