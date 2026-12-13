package lsp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/jsonrpc"
	"github.com/soywiz/vexascript/internal/project"
)

func (s *server) executeCommand(request jsonrpc.Request) jsonrpc.Response {
	var params struct {
		Command   string
		Arguments []json.RawMessage
	}
	if err := json.Unmarshal(request.Params, &params); err != nil {
		return request.Fail(-32602, err.Error())
	}
	switch params.Command {
	case editor.InstallDependenciesCommand:
		var target editor.DependencyInstallTarget
		if len(params.Arguments) == 0 || json.Unmarshal(params.Arguments[0], &target) != nil || target.PackageRoot == "" || target.PackageName == "" {
			return request.Fail(-32603, "Request workspace/executeCommand failed with message: Invalid dependency installation target")
		}
		if err := s.installDependencies(target); err != nil {
			return request.Fail(-32603, "Request workspace/executeCommand failed with message: "+err.Error())
		}
	case editor.RefreshDiagnosticsCommand:
	default:
		return request.Reply(nil)
	}
	for _, uri := range s.documentURIs {
		doc := s.docs[uri]
		updated := editor.OpenWithImports(uri, doc.Source, s.openProgram)
		if err := s.updateOpenDocument(uri, openDocument{updated, doc.version}); err != nil {
			return request.Fail(-32603, err.Error())
		}
	}
	return request.Reply(nil)
}

func (s *server) installDependencies(target editor.DependencyInstallTarget) error {
	root, err := filepath.Abs(target.PackageRoot)
	if err != nil {
		return err
	}
	allowed := false
	for _, workspace := range s.roots {
		if withinWorkspace(workspace, root) {
			allowed = true
			break
		}
	}
	if !allowed {
		return fmt.Errorf("Refusing to install dependencies outside the workspace: %s", root)
	}
	declared, err := project.DeclaresDependency(root, target.PackageName)
	if err != nil {
		return fmt.Errorf("Cannot read package.json in '%s'", root)
	}
	if !declared {
		return fmt.Errorf("Dependency '%s' is not declared in '%s/package.json'", target.PackageName, root)
	}
	if err := s.send("window/logMessage", map[string]any{"type": 3, "message": "Running npm install in " + root}); err != nil {
		return err
	}
	command := exec.Command("npm", "install")
	if runtime.GOOS == "windows" {
		command = exec.Command("cmd.exe", "/c", "npm.cmd", "install")
	}
	command.Dir = root
	var stdout, stderr bytes.Buffer
	command.Stdout, command.Stderr = &stdout, &stderr
	result := command.Run()
	for _, output := range []string{stdout.String(), stderr.String()} {
		if message := strings.TrimSpace(output); message != "" {
			if err := s.send("window/logMessage", map[string]any{"type": 3, "message": message}); err != nil {
				return err
			}
		}
	}
	if errors.Is(result, exec.ErrNotFound) {
		return fmt.Errorf("spawn npm ENOENT")
	}
	var status *exec.ExitError
	if errors.As(result, &status) {
		return fmt.Errorf("npm install failed with exit code %d", status.ExitCode())
	}
	return result
}

func withinWorkspace(workspace, candidate string) bool {
	path, err := filepath.Rel(workspace, candidate)
	if err != nil || path == ".." || strings.HasPrefix(path, ".."+string(filepath.Separator)) {
		return false
	}
	actualWorkspace, workspaceErr := filepath.EvalSymlinks(workspace)
	actualCandidate, candidateErr := filepath.EvalSymlinks(candidate)
	if workspaceErr == nil && candidateErr == nil {
		path, err = filepath.Rel(actualWorkspace, actualCandidate)
		return err == nil && path != ".." && !strings.HasPrefix(path, ".."+string(filepath.Separator))
	}
	return true
}
