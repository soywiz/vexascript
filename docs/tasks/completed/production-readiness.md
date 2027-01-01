# Production readiness

## Status

* [x] Completed

## Context

Baseline on main at `0fcfeff2` on 2027-01-01. The 985 shared CLI fixtures
include 146 LSP transcripts. The previous checkpoint passed 5,913 tests and
the strict three-way bootstrap. These figures measure existing checks, not
generated cases. Use pnpm 10 as in CI. The npm package already exports a
Vite adapter. The editor has two servers and shared protocol fixtures.

## Goal

Make both compilers reliable for real projects. Count distinct inputs, preserve
reproduction seeds and minimized failures, and distinguish confirmed defects
from differences in representation. Publish no packages or releases.

## Scope and acceptance criteria

* [x] P0. Add deterministic differential checks for valid, invalid, mutated
  and multi-file programs. Compare tokens, ASTs, types, diagnostics, emission,
  execution, formatting and LSP output. Check the compatible subset against
  official TypeScript. Bound execution and reduce failures to regression tests.
* [x] P0. Run at least 100,000 generated cases and fix the defects.
* [x] P0. Run three final independent campaigns of 10,000 cases each
  without new serious defects.
* [x] P0. Audit [type coverage](../advanced-typescript-type-system-coverage.md),
  generic inference, narrowing, overload resolution, declaration files and
  [package boundaries](../typescript-compatibility-gap-inventory.md). Check
  clean, deliberately broken and corrected copies of Pixi, Zod, Drizzle,
  React, Preact, Three.js, Hono, Kysely, Effect, tRPC, TanStack and RxJS.
* [x] P1. Complete [editor parity](../lsp-surface-parity-matrix.md) for navigation,
  references, completion, hints, diagnostics, safe rename, extraction, inline,
  member generation and fixes. Check real edits and undo in isolated VS Code
  profiles with both backends and in browser Monaco.
* [x] P1. Verify source maps, breakpoints, stepping in, over and out, locals,
  async and multi-file stacks in real VS Code debug sessions.
* [x] P1. Verify bidirectional TypeScript consumption, declaration generation,
  Vite, esbuild, VS Code test discovery, execution and debugging, source
  coverage, project creation, npm and VSIX installation.
* [x] P2. Review match, algebraic types, generic extensions, property
  delegation, structured concurrency, Result and macros. Complete features
  with established semantics and write proposals for design decisions.
* [x] Close all serious findings. Report tests, seeded runs, coverage by
  feature, failures, fixes and limitations with links to evidence.

## Results on 2027-01-01

* [Generated inputs](../../journal/2027-01-01-differential.md) and
  [final campaigns](../../journal/2027-01-01-language-parity.md) covered
  129,999 distinct programs across two checkpoints. The last three runs
  had no divergences. The regression replay also passed six editor projects.
* The [library audit](../../journal/2027-01-01-library-edits.md) passed 48
  error and undo cycles. The [imported call audit](../../journal/2027-01-01-imported-call-differential.md)
  covered 24 advanced type cases. Both CLIs passed the positive and negative
  [ambient re-export fixtures](../../../testFixtures/parity/ambient-reexports).
* The [expression edits](../../journal/2027-01-01-expression-refactors.md)
  and [debugger checks](../../journal/2027-01-01-vx-debugger.md) passed
  in isolated Linux VS Code profiles with the installed extension.
  Each of four debug sessions verified seven stops, locals and source paths.
  Both test explorers distinguished a passing test from a failing test and
  returned coverage on the original assertion.
* [Declaration consumers](../../journal/2027-01-01-declarations.md),
  the esbuild adapter, Vite, Question Kingdom, both installed npm commands
  and the Linux VSIX passed their integration checks.
* [Language decisions](../language-design.md) separate existing behavior
  from proposals that require a design choice.

## Reproduction and limits

Run `pnpm build`, `pnpm build:go`, `VEXA_GO=dist/vexa-go pnpm test`,
`go test ./...`, `go vet ./...`, `go test -race ./...` and the strict
bootstrap command in the [CI workflow](../../../.github/workflows/tests.yml).
Use the extension README for the real VS Code tests. See
[the validation journal](../../journal/2027-01-01-cloud-validation.md)
for test counts, environmental failures and test coverage boundaries.
