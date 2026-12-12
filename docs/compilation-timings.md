# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## Compilation times

| Workload | TypeScript time | Go time |
| --- | ---: | ---: |
| VexaScript compiler (transpile only) | 3.713 s | 2.031 s |
| VexaScript compiler (with VexaScript checks) | 28.028 s (6628 diagnostics) | 1.958 s (668 diagnostics) |
| Collections example (transpile only) | 0.569 s | 0.170 s |
| Collections example (with VexaScript checks) | 0.655 s | 0.335 s |
| Hello World (transpile only) | 0.561 s | 0.192 s |
| Hello World (with VexaScript checks) | 0.584 s | 0.164 s |

Transpile-only rows use `--transpile-only`. Checked rows omit that option and use each implementation's VexaScript checker.
Measurements include startup, parsing, semantic analysis, and JavaScript output on successful builds.
The compiler rows time one invocation per implementation. The TypeScript CLI starts via tsx. The transpile-only row uses the normal compiler entrypoint.
The checked row uses a shared VexaScript entrypoint that statically imports the compiler's bundled TypeScript sources, including modules the normal entrypoint loads dynamically.
A diagnostic count marks a timed rejection before emission.
The Collections and Hello World rows use the median of five fresh processes per mode and implementation. The TypeScript CLI runs as bundled JavaScript for these workloads.
Successful benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `93b004f1601c5795f62e6b476f10e82cf2b031cb6e474f2a18392fb908e6bff6`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `93b004f1601c5795f62e6b476f10e82cf2b031cb6e474f2a18392fb908e6bff6`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `93b004f1601c5795f62e6b476f10e82cf2b031cb6e474f2a18392fb908e6bff6`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.
