# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| TypeScript generation 1 | 3.603 s | passed |  |
| TypeScript generation 2 | 3.315 s | passed |  |
| TypeScript generation 3 | 3.002 s | passed |  |
| TypeScript bootstrap | 10.048 s | passed | fixed point c276997b675af667c2e881981db40cc9f998ac199de56ca81e18f77e88421451 |
| TypeScript sample | 0.838 s | passed | Compiled and ran sample.vx |
| Go (esbuild seed) generation 1 | 0.113 s | passed |  |
| Go (esbuild seed) generation 2 | 2.982 s | passed |  |
| Go (esbuild seed) generation 3 | 3.003 s | passed |  |
| Go (esbuild seed) bootstrap | 6.204 s | passed | fixed point c276997b675af667c2e881981db40cc9f998ac199de56ca81e18f77e88421451 |
| Cross-backend fixed point | 0.000 s | passed | Both series produce identical VexaScript bundles |
| Go sample | 0.657 s | passed | Compiled and ran sample.vx |
| Native fixture comparison | 3.625 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.
The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.
Fixed-point checks require the generated VexaScript bundles to match byte for byte.

## VexaScript fixture compilation

Five fresh CLI processes per backend built the same typed single-file VexaScript program.
Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.

| Backend | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| TypeScript | 0.673 s | 0.653 s | 0.822 s |
| Go | 0.004 s | 0.003 s | 0.005 s |
