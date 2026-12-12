# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| TypeScript generation 1 | 3.571 s | passed |  |
| TypeScript generation 2 | 2.996 s | passed |  |
| TypeScript generation 3 | 2.840 s | passed |  |
| TypeScript bootstrap | 9.514 s | passed | fixed point b81fb52a0a1c20837723d81664d9140977b4fc18392c5773521152a38b4e3533 |
| TypeScript sample | 0.858 s | passed | Compiled and ran sample.vx |
| Go (esbuild seed) generation 1 | 0.103 s | passed |  |
| Go (esbuild seed) generation 2 | 3.026 s | passed |  |
| Go (esbuild seed) generation 3 | 3.126 s | passed |  |
| Go (esbuild seed) bootstrap | 6.365 s | passed | fixed point b81fb52a0a1c20837723d81664d9140977b4fc18392c5773521152a38b4e3533 |
| Cross-backend fixed point | 0.000 s | passed | Both series produce identical VexaScript bundles |
| Go sample | 0.661 s | passed | Compiled and ran sample.vx |
| Native fixture comparison | 3.778 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.
The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.
Fixed-point checks require the generated VexaScript bundles to match byte for byte.

## VexaScript fixture compilation

Five fresh CLI processes per backend built the same typed single-file VexaScript program.
Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.

| Backend | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| TypeScript | 0.744 s | 0.701 s | 0.815 s |
| Go | 0.005 s | 0.004 s | 0.006 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 35 | 35 |
| Runtime integration | 33 | 32 |

Counts describe cases selected by the parity suite. The parity job reports their results separately.
