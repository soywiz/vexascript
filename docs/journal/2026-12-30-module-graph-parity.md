# Module graph parity, package navigation and asset types

## Reproduction

The same local JSON file can supply a typed object, a named binding and its raw text. In a bundle, TypeScript inferred the whole object for a named binding and inferred the array type from its first element. Go skipped named bindings. The valid and invalid examples under `testFixtures/parity/json-bindings/` exercise both checks. Run `pnpm build:go` and set `VEXA_GO` to the new host binary for `pnpm parity`.

Building the examples alone missed two independent LSP failures. In `lsp-json-bindings`, TypeScript reported MYL2022 for a valid text view of a JSON file. Go skipped the missing key check because JSON has no declaration program. The shared transcript requires a clean valid document and one MYL2020 on the original key when it is imported under an alias.

The first version of the wildcard navigation fixture let a general pattern and a specific pattern resolve to the same file. Giving the specific one its own destination made precedence observable. In `lsp-package-fields`, TypeScript fell back to the local import for a string-valued package export. Go also failed to follow nested conditions, fallback arrays and wildcard targets. Both servers now return the four declaration files with their exact symbol ranges.

## Cache lifetime

A path and modification time can describe two unrelated projects in different virtual filesystems. Isolating resolution by filesystem alone left stale full, public, selective and ambient views, including a file index keyed only by path. Package views and indexes now follow the parsed program. Combined ambient results depend on the identities of the contributing entries. Unchanged roots still rely on explicit graph invalidation for changes to transitive dependencies.

Moving the cache lookup after parsing initially doubled probes for a shared dependency in concurrent traversals. Sharing the pending result of each package query fixes that regression. Rejections evict the query so a transient read failure can be retried. The tests in `declarationCaches.test.ts` use the same path and revision in two workspaces and simulate a failed child read. The existing diamond import test also counts unsuccessful probes.

## Boundaries and verification

All 16 production modules in `compiler/modulegraph` now have matching paths. TypeScript editor range conversion and project session access stay in the editor. Package resolution, declarations and export lookup can run without a VS Code session. The structural test checks paths. Shared CLI and LSP fixtures check behavior.

A temporary VS Code workspace switched from Go to TypeScript and back. Each pass returned the same four package definitions, one missing key diagnostic, seven references and corresponding rename edits. Chromium loaded both Monaco workers and executed the playground sample without console errors. The previous profile runner had saved a JSON report with a final `.go` extension. Go package discovery tried to compile the report even in an ignored directory. Keep the final suffix of each report as `.json`.

The TypeScript, Go and esbuild bootstrap routes reached the same fixed point. Both checkers processed the compiler graph with zero diagnostics and the first native bundle matched TypeScript byte for byte.

## Checking the editor gesture

Calling `vscode.executeReferenceProvider` alone cannot verify the editor's alternative action. An extension test window reported that it had no focus and `editor.action.revealDefinition` left the active file unchanged. Opening returned locations manually proved their destinations but bypassed the original gesture.

Launch the VS Code executable through Playwright's Electron driver with an isolated user data directory, the unpacked development extension, and a temporary copy of `samples/pixi` with its dependencies. Open only `utils.vx`. Set `vexa.lsp.backend` in the profile before launch. Hold Command while clicking each declaration in the editor, wait for the references widget and dismiss it with Escape before moving on. Repeat with a fresh profile for the other backend.

| Declaration | References including declaration | Go, ms | TypeScript, ms |
| --- | ---: | ---: | ---: |
| `Vec2.x` | 10 | 214 | 312 |
| `operator+` at the plus sign | 3 | 50 | 44 |
| `Container.addTo` | 5 | 42 | 43 |
| `Vec2.x` again | 10 | 49 | 45 |

These are single observations from mouse movement to a visible references widget in the small workspace. They include editor work and serve as a responsiveness check. Independent provider tests removed one use of `x` and restored it, observed 10 → 9 → 10 results, and found both `roundRect` and `addTo` completions.

## Repository reference benchmark

Run `scripts/benchmarkReferences.cjs` with the native executable and executable JavaScript CLI from `9f21446e` and the rebuilt binaries in alternating order. Use `VEXA_RUNS=6` for each of `VEXA_CLOSED=1` and `VEXA_CLOSED=0`. The table shows medians in milliseconds. Each process began with a fresh server and the real repository as the workspace.

| Backend | Initial consumer state | First x before | First x after | Edited before | Edited after |
| --- | --- | ---: | ---: | ---: | ---: |
| Go | Closed | 146.64 | 147.32 | 0.31 | 0.30 |
| TypeScript | Closed | 406.19 | 399.61 | 57.61 | 57.95 |
| Go | Open | 59.29 | 58.59 | 0.29 | 0.29 |
| TypeScript | Open | 399.51 | 404.78 | 57.67 | 57.22 |

All runs returned identical locations, including after import removal and restoration. The initial query changed by less than 2% in every case. The seven warm TypeScript requests with an open consumer had a pooled median of 4.13 ms before and 6.03 ms after. The trace showed two groups near 6.5 and 3.5 ms, with the transition often occurring on request four or five. A second series with eight fresh processes per version and 30 warm iterations per process gave 4.14 ms before and 4.00 ms after. For requests 8–30, p95 was 5.30 ms before and 5.16 ms after. The short-run slowdown did not reproduce. These numbers do not establish a general speedup.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
