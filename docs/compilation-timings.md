# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## Compilation times

| Workload | TypeScript time | Go time |
| --- | ---: | ---: |
| VexaScript compiler (transpile only) | 3.916 s | 1.226 s |
| VexaScript compiler (with VexaScript checks) | 1.192 s (11 diagnostics) | 1.357 s (1701 diagnostics) |
| Collections example (transpile only) | 0.565 s | 0.006 s |
| Collections example (with VexaScript checks) | 0.566 s | 0.006 s |
| Hello World (transpile only) | 0.501 s | 0.005 s |
| Hello World (with VexaScript checks) | 0.548 s | 0.005 s |

Transpile-only rows use `--transpile-only`. Checked rows omit that option and use each implementation's VexaScript checker.
Measurements include startup, parsing, semantic analysis, and JavaScript output on successful builds.
The compiler rows time one invocation per implementation. The TypeScript CLI starts via tsx. The checked compiler uses a VexaScript entrypoint that imports the compiler's TypeScript sources.
A diagnostic count marks a timed rejection before emission.
The Collections and Hello World rows use the median of five fresh processes per mode and implementation. The TypeScript CLI runs as bundled JavaScript for these workloads.
Successful benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.
