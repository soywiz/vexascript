# Compilation timings

Local checkpoint on 13 December 2026 with Go 1.25.5.

## Compilation times

| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |
| --- | ---: | ---: | ---: | ---: |
| VexaScript compiler (transpile only) | 3.967 s | 2.428 s | 5.739 s | 0.675 s |
| VexaScript compiler (with type checks) | 27.358 s (1713 diagnostics) | 2.399 s (580 diagnostics) | 5.843 s | 0.962 s |
| Collections example (transpile only) | 0.561 s | 0.176 s | — | — |
| Collections example (with VexaScript checks) | 0.557 s | 0.179 s | — | — |
| Hello World (transpile only) | 0.548 s | 0.168 s | — | — |
| Hello World (with VexaScript checks) | 0.528 s | 0.161 s | — | — |

VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.
The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.
Official versions measured: TypeScript 6.0.3, TypeScript 7.0.2.
Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. Its transpile-only benchmark uses the normal compiler entrypoint, and its checked benchmark uses an entrypoint that statically imports the bundled sources, including modules the normal entrypoint loads dynamically.
A diagnostic count marks a timed rejection before emission.
Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.
Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.

## Self-hosting verification

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

- **TypeScript bootstrap** — passed. Fixed point `fc8f7f06c7f979b48c11342e3beea8fac0f89bca08b775c2f6534b324c75131b`. Ran sample.vx and verified Monaco syntax.
- **Independent esbuild seed bootstrap** — passed. Fixed point `fc8f7f06c7f979b48c11342e3beea8fac0f89bca08b775c2f6534b324c75131b`. Ran sample.vx and verified Monaco syntax.
- **Native Go bootstrap** — passed. Fixed point `fc8f7f06c7f979b48c11342e3beea8fac0f89bca08b775c2f6534b324c75131b`. Ran sample.vx and verified Monaco syntax.
- **First Go compiler** — passed. Ran sample.vx and verified Monaco syntax.
- **First compiler bundle comparison** — passed. Go and TypeScript produced byte-identical bundles.

Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.
