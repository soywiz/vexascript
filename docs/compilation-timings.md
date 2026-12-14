# Compilation timings

These first-build measurements are from the checked bundle pipeline change on 14 December 2026 using Go 1.25.5 and Node 22.24.0. GitHub Actions publishes the same table in the **Compiler parity and self-hosting** job summary and the `self-host-timings` artifact on every push and pull request. The job reports any compilation errors and requires the checked compiler bundles to match byte for byte.

## Compilation times

| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |
| --- | ---: | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 3.938 s | 1.650 s | 6.191 s | 0.790 s |
| VexaScript compiler (with type checks) | 16.869 s | 2.032 s | 6.362 s | 0.854 s |
| Collections example (transpile only) | 0.632 s | 0.140 s | — | — |
| Collections example (with VexaScript checks) | 0.649 s | 0.158 s | — | — |
| Hello World (transpile only) | 0.599 s | 0.131 s | — | — |
| Hello World (with VexaScript checks) | 0.592 s | 0.145 s | — | — |

VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.
The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.
Official versions measured: TypeScript 6.0.3, TypeScript 7.0.2.
Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. The VexaScript compiler rows use the same entrypoint, including modules the normal entrypoint loads dynamically.
A diagnostic count means the checked compilation failed its CI requirement.
Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.
Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `cec79e8dd1c2ce78fb93e3f57699799605803065a7af077a248e3c536ff22042`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `cec79e8dd1c2ce78fb93e3f57699799605803065a7af077a248e3c536ff22042`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `cec79e8dd1c2ce78fb93e3f57699799605803065a7af077a248e3c536ff22042`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.
- **Checked compiler bundles** — passed. Both VexaScript checkers reported zero diagnostics, emitted byte-identical bundles, and passed the sample and Monaco syntax checks.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.

## Paired performance measurements

All compilers built the same 170 compiler sources and benchmark entrypoint from `5ab974df`, the merge of PR 215. Cells are medians of four fresh processes per compiler and mode after one excluded warm-up. Runs rotated the compiler order on a host with a four-CPU quota. Both VexaScript revisions and implementations emitted the same bytes in both modes.

| Implementation | Compiler mode | Before | After | Time saved |
| --- | --- | ---: | ---: | ---: |
| TypeScript | Transpile only | 4.101 s | 3.932 s | 4.1% |
| TypeScript | With VexaScript checks | 21.008 s | 16.923 s | 19.4% |
| Go | Transpile only | 1.957 s | 1.808 s | 7.6% |
| Go | With VexaScript checks | 2.212 s | 1.915 s | 13.4% |

| Official compiler | Transpile only | With type checks |
| --- | ---: | ---: |
| TypeScript 6 | 5.816 s | 6.905 s |
| TypeScript 7 | 0.746 s | 0.945 s |

With checks, VexaScript TypeScript took 2.45× the TypeScript 6 time, and VexaScript Go took 2.03× the TypeScript 7 time in the paired runs. Both VexaScript checkers still do module analysis in dependency order. The native backend also emits module bodies concurrently before assembling the bundle in order. [Investigation and profiles](journal/2026-12-14-bundle-compilation-work.md)

Build the native CLI and independent seed, then run `pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --require-native-bootstrap --typescript-6 <tsc6> --typescript-7 <tsc7> --report /tmp/vexa-timings.md` from the repository root to reproduce the first-build table. The workflow pins both official versions and supplies their executable paths.
