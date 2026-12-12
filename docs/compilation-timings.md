# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| TypeScript generation 1 | 4.921 s | passed |  |
| TypeScript generation 2 | 3.217 s | passed |  |
| TypeScript generation 3 | 3.109 s | passed |  |
| TypeScript bootstrap | 11.395 s | passed | fixed point b81fb52a0a1c20837723d81664d9140977b4fc18392c5773521152a38b4e3533 |
| TypeScript sample | 0.718 s | passed | Compiled and ran sample.vx |
| Go (esbuild seed) generation 1 | 0.122 s | passed |  |
| Go (esbuild seed) generation 2 | 3.656 s | passed |  |
| Go (esbuild seed) generation 3 | 3.673 s | passed |  |
| Go (esbuild seed) bootstrap | 7.595 s | passed | fixed point b81fb52a0a1c20837723d81664d9140977b4fc18392c5773521152a38b4e3533 |
| Cross-backend fixed point | 0.000 s | passed | Both series produce identical VexaScript bundles |
| Go sample | 0.769 s | passed | Compiled and ran sample.vx |
| Native fixture comparison | 3.960 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.
The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.
Fixed-point checks require the generated VexaScript bundles to match byte for byte.

## VexaScript fixture compilation

Five fresh CLI processes per backend built the same typed single-file VexaScript program.
Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.

| Backend | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| TypeScript | 0.788 s | 0.701 s | 0.865 s |
| Go | 0.006 s | 0.005 s | 0.008 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 39 | 39 |
| Repository console samples | 42 | 16 |
| Runtime integration | 33 | 33 |

The parity job reports CLI and runtime results. The test job reports console sample results.
