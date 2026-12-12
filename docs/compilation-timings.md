# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 7.138 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 4.526 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 8.635 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 20.587 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (TypeScript implementation) generated compiler sample and syntax | 1.962 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| esbuild (Go API) generation 1 | 0.496 s | passed |  |
| esbuild (Go API) generation 2 | 6.669 s | passed |  |
| esbuild (Go API) generation 3 | 7.194 s | passed |  |
| esbuild (Go API) bootstrap | 14.618 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample and syntax | 2.297 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| VexaScript (native Go implementation) generation 1 | 2.775 s | passed |  |
| VexaScript (native Go implementation) generation 2 | 7.608 s | passed |  |
| VexaScript (native Go implementation) generation 3 | 7.906 s | passed |  |
| VexaScript (native Go implementation) bootstrap | 18.538 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (native Go implementation) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| VexaScript (native Go implementation) generated compiler sample and syntax | 2.685 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first-generation compiler sample and syntax | 2.142 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first generation compared with TypeScript | 0.020 s | passed | The executable compiler bundles are byte-identical |
| Typed single file benchmark | 6.568 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 6.308 s | passed | Five builds per backend with byte-identical artifacts |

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
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.288 s | 1.166 s | 1.441 s |
| Typed single file | Go implementation (native) | 0.012 s | 0.009 s | 0.039 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.327 s | 1.005 s | 1.441 s |
| Mixed Node package bundle | Go implementation (native) | 0.018 s | 0.016 s | 0.030 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 94 | 94 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 40 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
