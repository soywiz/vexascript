# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **passed** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 4.631 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 3.652 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 5.794 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 14.252 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (TypeScript implementation) generated compiler sample and syntax | 1.662 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| esbuild (Go API) generation 1 | 0.438 s | passed |  |
| esbuild (Go API) generation 2 | 4.193 s | passed |  |
| esbuild (Go API) generation 3 | 4.766 s | passed |  |
| esbuild (Go API) bootstrap | 9.601 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample and syntax | 1.913 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| VexaScript (native Go implementation) generation 1 | 2.437 s | passed |  |
| VexaScript (native Go implementation) generation 2 | 5.549 s | passed |  |
| VexaScript (native Go implementation) generation 3 | 5.308 s | passed |  |
| VexaScript (native Go implementation) bootstrap | 13.513 s | passed | fixed point eedd54e787bdbde945f55fde014d5a84712fbb88b3f8e898a8dd048314ffe0ec |
| VexaScript (native Go implementation) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| VexaScript (native Go implementation) generated compiler sample and syntax | 1.602 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first-generation compiler sample and syntax | 1.848 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first generation compared with TypeScript | 0.004 s | passed | The executable compiler bundles are byte-identical |
| Typed single file benchmark | 6.404 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 5.911 s | passed | Five builds per backend with byte-identical artifacts |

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
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.213 s | 1.153 s | 1.452 s |
| Typed single file | Go implementation (native) | 0.008 s | 0.007 s | 0.010 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.277 s | 0.926 s | 1.347 s |
| Mixed Node package bundle | Go implementation (native) | 0.013 s | 0.006 s | 0.019 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 92 | 92 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 39 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
