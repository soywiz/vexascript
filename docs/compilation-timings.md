# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| TypeScript generation 1 | 4.289 s | passed |  |
| TypeScript generation 2 | 2.774 s | passed |  |
| TypeScript generation 3 | 3.111 s | passed |  |
| TypeScript bootstrap | 10.281 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| TypeScript sample | 0.665 s | passed | Compiled and ran sample.vx |
| Go (esbuild seed) generation 1 | 0.112 s | passed |  |
| Go (esbuild seed) generation 2 | 2.772 s | passed |  |
| Go (esbuild seed) generation 3 | 2.903 s | passed |  |
| Go (esbuild seed) bootstrap | 5.902 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| Cross-backend fixed point | 0.000 s | passed | Both series produce identical VexaScript bundles |
| Go sample | 0.669 s | passed | Compiled and ran sample.vx |
| Native fixture comparison | 3.648 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.
The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.
Fixed-point checks require the generated VexaScript bundles to match byte for byte.

## VexaScript fixture compilation

Five fresh CLI processes per backend built the same typed single-file VexaScript program.
Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.

| Backend | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| TypeScript | 0.727 s | 0.625 s | 0.827 s |
| Go | 0.005 s | 0.004 s | 0.005 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 46 | 46 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 25 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
