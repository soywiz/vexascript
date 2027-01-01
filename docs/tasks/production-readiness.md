# Production readiness

## Status

* [ ] Active

## Context

Baseline on main at `0fcfeff2` on 2027-01-01. The 985 shared CLI fixtures
include 146 LSP transcripts. The previous checkpoint passed 5,913 tests and
the strict three-way bootstrap. These figures measure existing checks, not
generated cases. Use pnpm 10 as in CI. The npm package already exports a
Vite adapter. The editor has two servers and shared protocol fixtures.

## Goal

Make both compilers reliable for real projects. Count distinct inputs, preserve
reproduction seeds and minimized failures, and distinguish confirmed defects
from differences in representation. Ship no packages or remote changes.

## Scope and acceptance criteria

* [x] P0. Add deterministic differential checks for valid, invalid, mutated
  and multi-file programs. Compare tokens, ASTs, types, diagnostics, emission,
  execution, formatting and LSP output. Check the compatible subset against
  official TypeScript. Bound execution and reduce failures to regression tests.
* [x] P0. Run at least 100,000 generated cases and fix the defects.
* [ ] P0. Run three final independent campaigns of 10,000 cases each
  without new serious defects.
* [ ] P0. Audit [type coverage](advanced-typescript-type-system-coverage.md),
  generic inference, narrowing, overload resolution, declaration files and
  [package boundaries](typescript-compatibility-gap-inventory.md). Check
  clean, deliberately broken and corrected copies of Pixi, Zod, Drizzle,
  React, Preact, Three.js, Hono, Kysely, Effect, tRPC, TanStack and RxJS.
* [ ] P1. Complete [editor parity](lsp-surface-parity-matrix.md) for navigation,
  references, completion, hints, diagnostics, safe rename, extraction, inline,
  member generation and fixes. Check real edits and undo in isolated VS Code
  profiles with both backends and in browser Monaco.
* [ ] P1. Verify source maps, breakpoints, stepping in, over and out, locals,
  async and multi-file stacks in real VS Code debug sessions.
* [ ] P1. Verify bidirectional TypeScript consumption, declaration generation,
  Vite, esbuild, VS Code test discovery, execution and debugging, source
  coverage, project creation, npm and VSIX installation.
* [ ] P2. Review match, algebraic types, generic extensions, property
  delegation, structured concurrency, Result and macros. Complete features
  with established semantics and write proposals for design decisions.
* [ ] Close all serious findings. Report tests, seeded runs, coverage by
  feature, failures, fixes and limitations with links to evidence.

## Tests

Use focused red and green checks first. Run `pnpm test`, `pnpm cli vexa
testFixtures/sample.vx`, native tests, vet, race checks, parity, strict
self-hosting, editor and browser integration, and local package smoke tests
before sign-off. Keep evidence for each checkpoint.

## Findings and measurements

* Initial audit. Both build commands map a source in a sibling directory
  to the output directory. Verify the original source path in the debugger.
* Initial library probes. Go missed errors on modified property accesses in
  four sample projects. Reproduce with small declarations before fixing.
* [Compiler campaign](../journal/2027-01-01-differential.md). The first
  100,000 distinct inputs passed. A separate 24-case probe of advanced
  types exposed additional gaps in remapped keys, constrained calls, local
  overloads, callback inference and discriminant narrowing. Recheck these
  independently of the generated arithmetic cases.
* [Library edits](../journal/2027-01-01-library-edits.md). All 48 real
  error and undo cycles across 12 packages passed. The first full run
  had four React failures. Focused checks now pass after correcting
  declaration provenance. Repeat the full suite before committing.
* [Imported calls and overloads](../journal/2027-01-01-imported-call-differential.md).
  All 24 advanced type cases now agree. Investigate remaining ambient
  star re-exports before closing the type audit.
* [Source debugger](../journal/2027-01-01-vx-debugger.md). Both isolated
  profiles passed seven stops each, including source, locals, stack and
  a test assertion. Check cross-file debugging of bundles separately.
