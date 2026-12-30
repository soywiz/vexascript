package project

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProjectFilesShareParentProbesWithinOneScan(t *testing.T) {
	root := t.TempDir()
	files := make(ProjectFiles)
	files.ResolveImportPaths(filepath.Join(root, "left"))
	config := filepath.Join(root, "vexascript.json")
	if _, ok := files[config]; !ok {
		t.Fatal("missing parent probe")
	}
	if err := os.WriteFile(config, []byte(`{"compilerOptions":{"baseUrl":"./src"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	right := filepath.Join(root, "right")
	if got := files.ResolveImportPaths(right).BaseURL; got != "" {
		t.Fatalf("changed during the scan: %q", got)
	}
	if got := make(ProjectFiles).ResolveImportPaths(right).BaseURL; got != filepath.Join(root, "src") {
		t.Fatalf("stale config: %q", got)
	}
}
