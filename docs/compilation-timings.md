# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| TypeScript generation 1 | 3.618 s | passed |  |
| TypeScript generation 2 | 3.196 s | passed |  |
| TypeScript generation 3 | 3.305 s | passed |  |
| TypeScript bootstrap | 10.229 s | passed | fixed point ab31aee08de7f7c64f13122b0105fdeaf76b5c8a1a64b9222e8bc8769570202e |
| TypeScript sample | 0.722 s | passed | Compiled and ran sample.vx |
| Go (esbuild seed) generation 1 | 0.122 s | passed |  |
| Go (esbuild seed) generation 2 | 3.444 s | passed |  |
| Go (esbuild seed) generation 3 | 3.297 s | passed |  |
| Go (esbuild seed) bootstrap | 6.966 s | passed | fixed point ab31aee08de7f7c64f13122b0105fdeaf76b5c8a1a64b9222e8bc8769570202e |
| Cross-backend fixed point | 0.000 s | passed | Both series produce identical VexaScript bundles |
| Go sample | 0.879 s | passed | Compiled and ran sample.vx |
| Native fixture comparison | 3.572 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.
The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.
Fixed-point checks require the generated VexaScript bundles to match byte for byte.

## VexaScript fixture compilation

Five fresh CLI processes per backend built the same typed single-file VexaScript program.
Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.

| Backend | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| TypeScript | 0.690 s | 0.684 s | 0.793 s |
| Go | 0.004 s | 0.004 s | 0.005 s |
