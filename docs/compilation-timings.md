# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 6.417 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 6.346 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 5.481 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 18.441 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (TypeScript implementation) generated compiler sample and syntax | 1.363 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| esbuild (Go API) generation 1 | 0.258 s | passed |  |
| esbuild (Go API) generation 2 | 6.043 s | passed |  |
| esbuild (Go API) generation 3 | 5.718 s | passed |  |
| esbuild (Go API) bootstrap | 12.192 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample and syntax | 1.446 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| VexaScript (native Go implementation) generation 1 | 2.045 s | passed |  |
| VexaScript (native Go implementation) generation 2 | 5.272 s | passed |  |
| VexaScript (native Go implementation) generation 3 | 5.013 s | passed |  |
| VexaScript (native Go implementation) bootstrap | 12.515 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (native Go implementation) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| VexaScript (native Go implementation) generated compiler sample and syntax | 1.590 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first-generation compiler sample and syntax | 1.321 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first generation compared with TypeScript | 0.004 s | passed | The executable compiler bundles are byte-identical |
| Typed single file benchmark | 6.052 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 5.826 s | passed | Five builds per backend with byte-identical artifacts |

Each generation is a fresh process. Times include process startup and output writes.
The first generation bundles the VexaScript compiler's TypeScript sources with semantic checks disabled.
Subsequent generations run the generated JavaScript VexaScript compiler.

The esbuild seed uses the independent esbuild Go API. The native Go bootstrap uses the VexaScript Go CLI.

Fixed-point checks compare the generated VexaScript bundles byte for byte.

## Native compiler benchmarks on VexaScript inputs

Five fresh CLI processes per backend built each workload. The TypeScript backend uses the self-hosted JavaScript compiler.
Measurements include process startup, compilation and writes. The resulting artifacts were checked byte for byte.

| Workload | Backend | Median | Minimum | Maximum |
| --- | --- | ---: | ---: | ---: |
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.144 s | 1.097 s | 1.309 s |
| Typed single file | Go implementation (native) | 0.008 s | 0.006 s | 0.015 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.102 s | 0.993 s | 1.311 s |
| Mixed Node package bundle | Go implementation (native) | 0.008 s | 0.005 s | 0.014 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 90 | 90 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 37 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
