# Compilation timings

These first-build measurements are from the native compiler performance change on 13 December 2026 using Go 1.25.5 and Node 22.24.0. GitHub Actions publishes the same table in the **Compiler parity and self-hosting** job summary and the `self-host-timings` artifact on every push and pull request. The job reports any compilation errors and requires the checked compiler bundles to match byte for byte.

## Compilation times

| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |
| --- | ---: | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 4.636 s | 2.897 s | 8.131 s | 0.915 s |
| VexaScript compiler (with type checks) | 54.186 s | 4.257 s | 7.051 s | 1.177 s |
| Collections example (transpile only) | 0.702 s | 0.173 s | — | — |
| Collections example (with VexaScript checks) | 0.825 s | 0.325 s | — | — |
| Hello World (transpile only) | 0.776 s | 0.158 s | — | — |
| Hello World (with VexaScript checks) | 0.651 s | 0.166 s | — | — |

VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.
The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.
The official baselines are TypeScript 6.0.3 and TypeScript 7.0.2.
Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. The VexaScript compiler rows use the same entrypoint, including modules the normal entrypoint loads dynamically.
A diagnostic count means the checked compilation failed its CI requirement.
Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.
Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Verification passed on Linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `d5dd70e4c5166f6a8a7c1b9384f68eef93cabb50d37174525f6a9d63124a88da`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `d5dd70e4c5166f6a8a7c1b9384f68eef93cabb50d37174525f6a9d63124a88da`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `d5dd70e4c5166f6a8a7c1b9384f68eef93cabb50d37174525f6a9d63124a88da`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.
- **Checked compiler bundles** — passed. Both VexaScript checkers reported zero diagnostics, emitted byte-identical bundles, and passed the sample and Monaco syntax checks.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.

## Native Go performance

These paired local measurements use the compiler sources and benchmark entrypoint produced by `scripts/selfHostCi.ts`. Each cell is the median of five fresh processes after one warm-up per compiler and mode. The runs alternate the backend order on the same host with a four-CPU quota. Every native run emitted the same bytes as the checked baseline from the merge of PR 213 (`2e4dd1d6`).

| Compiler mode | VexaScript Go before | VexaScript Go after | Time saved | TypeScript 7 Go |
| --- | ---: | ---: | ---: | ---: |
| Transpile only | 3.557 s | 2.572 s | 27.7% | 1.043 s |
| With VexaScript checks | 4.282 s | 2.823 s | 34.1% | 1.106 s |

The main cost in VexaScript was preparing the compiler sources and analyzing the module graph. Building the JavaScript bundle took roughly 0.1–0.2 s in the instrumented runs. Before the change, splitting compound tokens such as `>>` in nested generics copied the complete token array. This accounted for about 36% of the unchecked Go allocation profile. Garbage collection accounted for about 32% of sampled CPU time. The median parse phase fell from 1.383 s to 0.558 s in the unchecked profile and from 1.246 s to 0.677 s in the checked profile. The optimized compiler keeps a cursor within the original tokens, reserves a bounded token buffer, compares grammar tokens without decoding them, and avoids repeated splitting of simple type names.

With its extended diagnostics enabled, TypeScript 7 reported 0.157 s parsing and 0.037 s binding in one unchecked run, with zero time in the checker. A checked run spent 0.190 s parsing, 0.043 s binding, and 0.675 s in its checker. VexaScript runs module analysis in both modes because JavaScript lowering uses the resulting type and binding information. The optimized compiler still spends most of its time in that analysis. The official baseline emits per file and the VexaScript workload includes a runtime module graph and single-bundle output.

Build the native CLI and independent seed, then run `pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --require-native-bootstrap --typescript-6 <tsc6> --typescript-7 <tsc7> --report /tmp/vexa-timings.md` from the repository root to reproduce the first-build table. The workflow pins both official versions and supplies their executable paths.
