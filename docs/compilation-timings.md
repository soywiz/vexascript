# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## Compilation times

| Workload | TypeScript time | Go time |
| --- | ---: | ---: |
| VexaScript compiler (transpile only) | 7.428 s | 2.389 s |
| VexaScript compiler (with type checks) | 16.466 s | 13.491 s |
| Collections example | 1.151 s | 0.014 s |
| Hello World | 1.001 s | 0.014 s |

Both compiler rows measure the first bundle. The TypeScript CLI starts via tsx in these rows.
With type checks enabled, both CLIs validate the TypeScript project with tsc before writing the bundle.
The example and Hello World rows are medians of five fresh processes per implementation. The TypeScript CLI runs as bundled JavaScript for these two rows.
All timings include process startup and output writes. Checked compiler, example and Hello World bundles are compared byte for byte.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.
- **typescript compiler bundle with type checks** — passed. Passed tsc and produced the fixed-point bundle.
- **go compiler bundle with type checks** — passed. Passed tsc and produced the fixed-point bundle.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.
