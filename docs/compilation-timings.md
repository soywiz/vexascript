# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 5.285 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 4.768 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 3.100 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 13.271 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| VexaScript (TypeScript implementation) generated compiler sample | 0.951 s | passed | Compiled and ran sample.vx |
| esbuild (Go API) generation 1 | 0.148 s | passed |  |
| esbuild (Go API) generation 2 | 3.096 s | passed |  |
| esbuild (Go API) generation 3 | 3.257 s | passed |  |
| esbuild (Go API) bootstrap | 6.615 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| Fixed point across the two seeds | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample | 0.729 s | passed | Compiled and ran sample.vx |
| Typed single file benchmark | 3.008 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 3.602 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
The first generation bundles the VexaScript compiler's TypeScript sources with semantic checks disabled.
Subsequent generations run the generated JavaScript VexaScript compiler.

The second seed is produced by esbuild through its Go API.
**Native Go bootstrap of the TypeScript compiler sources: pending.**

Fixed-point checks compare the generated VexaScript bundles byte for byte.

## Native compiler benchmarks on VexaScript inputs

Five fresh CLI processes per backend built each workload. The TypeScript backend uses the self-hosted JavaScript compiler.
Measurements include process startup, compilation and writes. The resulting artifacts were checked byte for byte.

| Workload | Backend | Median | Minimum | Maximum |
| --- | --- | ---: | ---: | ---: |
| Typed single file | TypeScript implementation (bundled JavaScript) | 0.586 s | 0.525 s | 0.675 s |
| Typed single file | Go implementation (native) | 0.005 s | 0.004 s | 0.007 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 0.615 s | 0.568 s | 1.030 s |
| Mixed Node package bundle | Go implementation (native) | 0.005 s | 0.005 s | 0.006 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 70 | 70 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 36 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
