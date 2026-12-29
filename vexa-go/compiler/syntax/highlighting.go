package syntax

import (
	"fmt"
	"slices"
	"strings"

	"github.com/soywiz/vexascript"
)

// RenderSyntaxTarget returns the editor definitions built by pnpm syntax:assets.
func RenderSyntaxTarget(target string) ([]byte, error) {
	if !slices.Contains(SyntaxTargets, target) {
		return nil, fmt.Errorf("Unsupported syntax target %q. Supported targets: %s", target, strings.Join(SyntaxTargets, ", "))
	}
	if target == "textmate" {
		target = "vscode-grammar"
	}
	return vexascript.SyntaxAsset(target)
}
