# Compilation timings

These first-build measurements are from the checked compiler performance change on 14 December 2026 using Go 1.25.5 and Node 22.24.0. GitHub Actions publishes the same table in the **Compiler parity and self-hosting** job summary and the `self-host-timings` artifact on every push and pull request. The job reports any compilation errors and requires the checked compiler bundles to match byte for byte.

## Compilation times

| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |
| --- | ---: | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 4.043 s | 2.361 s | 6.713 s | 1.208 s |
| VexaScript compiler (with type checks) | 22.780 s | 2.008 s | 7.633 s | 1.340 s |
| Collections example (transpile only) | 0.626 s | 0.139 s | — | — |
| Collections example (with VexaScript checks) | 0.671 s | 0.158 s | — | — |
| Hello World (transpile only) | 0.550 s | 0.132 s | — | — |
| Hello World (with VexaScript checks) | 0.629 s | 0.163 s | — | — |

VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.
The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.
Official versions measured: TypeScript 6.0.3, TypeScript 7.0.2.
Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. The VexaScript compiler rows use the same entrypoint, including modules the normal entrypoint loads dynamically.
A diagnostic count means the checked compilation failed its CI requirement.
Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.
Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `8c8e29718fa5ec45432ad9caf67fe7efda9e5a24b082d7cf2f14709ebe420418`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `8c8e29718fa5ec45432ad9caf67fe7efda9e5a24b082d7cf2f14709ebe420418`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `8c8e29718fa5ec45432ad9caf67fe7efda9e5a24b082d7cf2f14709ebe420418`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.
- **Checked compiler bundles** — passed. Both VexaScript checkers reported zero diagnostics, emitted byte-identical bundles, and passed the sample and Monaco syntax checks.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.

## Paired performance measurements

Both revisions compiled the same 170 compiler sources and benchmark entrypoint from `c5ea1372`, the merge of PR 214. Cells are medians after one excluded warm-up per compiler and mode. The runs used fresh processes and rotated the order on one host with a four-CPU quota. The TypeScript backend has four measured runs per cell. The Go backend and official TypeScript 7 have five. All VexaScript runs succeeded and emitted the same bytes across revisions, modes and implementations.

| Implementation | Compiler mode | Before | After | Time saved |
| --- | --- | ---: | ---: | ---: |
| TypeScript | Transpile only | 4.484 s | 3.857 s | 14.0% |
| TypeScript | With VexaScript checks | 41.813 s | 21.493 s | 48.6% |
| Go | Transpile only | 2.650 s | 2.015 s | 23.9% |
| Go | With VexaScript checks | 2.861 s | 2.257 s | 21.1% |

TypeScript 7 ran in 0.790 s with `--noCheck` and 0.939 s with checks on the same sources. VexaScript Go took 2.55× and 2.40× those times, respectively. VexaScript performs module analysis in both modes because its JavaScript lowering consumes binding and type information.

Before the change, roughly 19 CPU seconds in the profiled TypeScript build went to repeatedly walking imported declaration trees. A per-bundle index visits each declaration once and keeps visibility and provenance scoped to the individual checker. The Go baseline spent roughly 0.30 CPU seconds and 133 MB of sampled allocations rebuilding lexical scopes for imported aliases. Go now reuses a scope within a check when aliases come from the same lexical program. The native CLI can also parse source dependencies ahead of graph traversal while retaining diagnostic order. [Investigation and profiles](journal/2026-12-14-checked-compiler-performance.md)

Build the native CLI and independent seed, then run `pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --require-native-bootstrap --typescript-6 <tsc6> --typescript-7 <tsc7> --report /tmp/vexa-timings.md` from the repository root to reproduce the first-build table. The workflow pins both official versions and supplies their executable paths.
