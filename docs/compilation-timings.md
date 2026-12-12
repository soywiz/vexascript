# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## Compilation times

| Workload | TypeScript time | Go time |
| --- | ---: | ---: |
| VexaScript compiler (transpile only) | 3.701 s | 1.513 s |
| Collections example | 0.585 s | 0.006 s |
| Hello World | 0.607 s | 0.006 s |

Each workload runs with `--transpile-only`. Measurements include startup, parsing, semantic analysis for emission, and JavaScript output writes.
The compiler row measures the first bundle. The TypeScript CLI starts via tsx in this row.
The example and Hello World rows are medians of five fresh processes per implementation. The TypeScript CLI runs as bundled JavaScript for these two rows.
Both implementations' bundles are compared byte for byte.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.
