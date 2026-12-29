// Package test locates portable fixtures for compiler package tests.
package test

import "path/filepath"

// ParityDir is relative to the package directory used by go test.
func ParityDir(group string) string {
	return filepath.Join("..", "..", "..", "testFixtures", "parity", group)
}
