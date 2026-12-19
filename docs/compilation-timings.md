# Compilation timings

These first-build measurements are from the native bundle project options change on 14 December 2026 using Go 1.25.5 and Node 22.24.0. GitHub Actions publishes the same table in the **Compiler parity and self-hosting** job summary and the `self-host-timings` artifact on every push and pull request. The job reports any compilation errors and requires the checked compiler bundles to match byte for byte.

## Compilation times

| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |
| --- | ---: | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 4.124 s | 1.128 s | 5.935 s | 0.788 s |
| VexaScript compiler (with type checks) | 12.832 s | 1.617 s | 6.340 s | 1.042 s |
| Collections example (transpile only) | 0.618 s | 0.135 s | — | — |
| Collections example (with VexaScript checks) | 0.559 s | 0.151 s | — | — |
| Hello World (transpile only) | 0.553 s | 0.144 s | — | — |
| Hello World (with VexaScript checks) | 0.522 s | 0.138 s | — | — |

VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.
The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.
Official versions measured: TypeScript 6.0.3, TypeScript 7.0.2.
Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. The VexaScript compiler rows use the same entrypoint, including modules the normal entrypoint loads dynamically.
A diagnostic count means the checked compilation failed its CI requirement.
Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.
Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `49f29cee1497c14f12be198be85336bcd04dbd4d37b85ddb26a77917f5c512b3`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `49f29cee1497c14f12be198be85336bcd04dbd4d37b85ddb26a77917f5c512b3`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `49f29cee1497c14f12be198be85336bcd04dbd4d37b85ddb26a77917f5c512b3`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.
- **Checked compiler bundles** — passed. Both VexaScript checkers reported zero diagnostics, emitted byte-identical bundles, and passed the sample and Monaco syntax checks.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.

## Paired performance measurements for PR 216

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

## Native transpile-only follow-up

Five paired runs on the same frozen sources measured the Go change that uses callable signatures in raw TypeScript modules. Runs rotated compiler order after one warm-up and used four Go workers. Both VexaScript versions produced identical bundles.

| Workload | VexaScript Go before | VexaScript Go after | TypeScript 7 |
| --- | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 1.853 s | 0.917 s | 0.821 s |

VexaScript Go spent 0.534 s in analysis, down from 1.345 s, for a 50.5% reduction in total elapsed time. The TypeScript reference emits JavaScript per file. [Phase breakdown and investigation](journal/2026-12-14-unchecked-native-bundle-analysis.md)

## Checked-bundle follow-up

On the frozen self-hosting workload, the TypeScript implementation took 15.562 s with checks, down from 17.635 s. The same three paired runs measured a median of 8.023 s for TypeScript 6. The native Go compiler reduced median peak memory from 465.3 MiB to 364.9 MiB across six paired checked runs. A second native series measured 2.087 s before and 1.969 s after overlapping declaration preparation with module discovery. Both implementations continued to produce the same bundle. [Measurements and investigation](journal/2026-12-14-checked-bundle-memory-and-call-work.md)

## Native parallel checking

Six paired checked builds of the current compiler sources with four Go workers measured a reduction from 1.962 s to 1.394 s. Peak RSS increased from 353.1 MiB to 426.1 MiB. Output matched byte for byte. [Measurements and investigation](journal/2026-12-14-parallel-native-type-checks.md)

## TypeScript analysis passes

Three paired checked builds of the frozen compiler sources measured a reduction from 15.395 s to 14.363 s for VexaScript's TypeScript backend. TypeScript 6 took 7.126 s in the same series. Both VexaScript revisions produced identical bundles. [Measurements and investigation](journal/2026-12-14-typescript-analysis-passes.md)

## Source tokens and declaration reuse

Six paired native transpile-only builds reduced median peak RSS from 321.2 MiB to 227.0 MiB. Median time went from 1.100 s to 0.970 s. Three paired checked TypeScript builds measured 14.636 s before reusing declaration data and 14.154 s after. A second series measured 13.914 s before reusing alias expansions and 13.543 s after. Each series preserved bundle bytes. [Measurements and investigation](journal/2026-12-14-compiler-token-and-declaration-reuse.md)

## Local import resolution

Three paired checked builds of the frozen compiler sources measured a reduction from 14.078 s to 12.409 s (11.9%) for VexaScript TypeScript. Both compiler revisions produced identical bundles. Named imports resolved to project source use the declarations and types collected by the module graph. [Measurements and investigation](journal/2026-12-14-local-import-resolution.md)

## Bundle dependency scan

Four paired transpile-only builds of the frozen compiler sources measured a reduction from 3.825 s to 3.537 s for VexaScript TypeScript and from 489.0 MiB to 445.6 MiB in median peak RSS. The same checked comparison measured 12.594 s and 12.433 s, with peak RSS falling from 675.2 MiB to 574.8 MiB. All bundles were identical byte for byte. [Measurements and investigation](journal/2026-12-14-bundle-dependency-scan.md)

## Streaming bundle dependency scan

Four paired builds measured a reduction in median peak RSS from 438.4 MiB to 393.9 MiB in transpile-only mode and from 573.2 MiB to 531.3 MiB with VexaScript checks. Elapsed times were similar and each bundle was identical byte for byte. [Measurements and investigation](journal/2026-12-14-streaming-bundle-dependencies.md)

## Native lexer token storage

Nine paired Go builds measured 1.395 s before and 1.355 s after with VexaScript checks. Peak RSS decreased from 432.2 MiB to 349.0 MiB. Transpile-only builds took 0.932 s before and 0.866 s after. Both versions emitted identical bundles. [Measurements and investigation](journal/2026-12-14-native-lexer-token-storage.md)

## Native project option reuse

Seven paired checked builds reduced the Go median elapsed time from 1.507 s to 1.414 s. The same builds took 0.958 s with TypeScript 7. A syscall trace recorded 1,858 configuration file open attempts before and 493 after. Both VexaScript revisions produced the same bundle. [Measurements and investigation](journal/2026-12-14-native-bundle-project-options.md)

## Local export and declaration resolution

Paired builds of the 170 compiler sources from `726e9210` used Node 24.22.3 and Go 1.25.5 with a four-CPU quota. The TypeScript CLI ran as a JavaScript bundle. The table shows medians of four fresh processes per TypeScript variant and six per Go variant, with the compiler order rotated after one excluded warm-up. All VexaScript bundles matched byte for byte.

| Workload | VexaScript TypeScript before | VexaScript TypeScript after | VexaScript Go before | VexaScript Go after |
| --- | ---: | ---: | ---: | ---: |
| Compiler (transpile only) | 3.003 s | 2.875 s | 0.759 s | 0.784 s |
| Compiler (with type checks) | 9.755 s | 9.548 s | 1.285 s | 1.196 s |

TypeScript 7.0.2 took 0.850 s with checks in the native series. A separate TypeScript series on the same sources and host measured 5.446 s with checks for TypeScript 6.0.3. The native transpile-only difference changed direction across series. [Measurements and investigation](journal/2026-12-19-compiler-check-work.md)

Build the native CLI and independent seed, then run `pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --require-native-bootstrap --typescript-6 <tsc6> --typescript-7 <tsc7> --report /tmp/vexa-timings.md` from the repository root to reproduce the first-build table. The workflow pins both official versions and supplies their executable paths.
