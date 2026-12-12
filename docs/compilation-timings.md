# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **checks passed, output parity incomplete** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 4.067 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 3.444 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 3.805 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 11.536 s | passed | fixed point 65a9add58f115a761f14d1411bda258977540c469bb225d17405582172c40229 |
| VexaScript (TypeScript implementation) generated compiler sample and syntax | 2.189 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| esbuild (Go API) generation 1 | 0.343 s | passed |  |
| esbuild (Go API) generation 2 | 5.274 s | passed |  |
| esbuild (Go API) generation 3 | 4.064 s | passed |  |
| esbuild (Go API) bootstrap | 9.830 s | passed | fixed point 65a9add58f115a761f14d1411bda258977540c469bb225d17405582172c40229 |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample and syntax | 1.501 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| VexaScript (native Go implementation) generation 1 | 2.184 s | passed |  |
| VexaScript (native Go implementation) generation 2 | 5.529 s | passed |  |
| VexaScript (native Go implementation) generation 3 | 5.693 s | passed |  |
| VexaScript (native Go implementation) bootstrap | 13.557 s | passed | fixed point 65a9add58f115a761f14d1411bda258977540c469bb225d17405582172c40229 |
| VexaScript (native Go implementation) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| VexaScript (native Go implementation) generated compiler sample and syntax | 1.374 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first-generation compiler sample and syntax | 1.449 s | passed | Compiled and ran sample.vx and verified Monaco syntax |
| Native Go first generation compared with TypeScript | 0.004 s | pending | Compiler bundles differ (3845598 native Go bytes, 3873583 TypeScript bytes) |
| Typed single file benchmark | 5.324 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 5.821 s | passed | Five builds per backend with byte-identical artifacts |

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
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.056 s | 0.925 s | 1.152 s |
| Typed single file | Go implementation (native) | 0.009 s | 0.006 s | 0.022 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.112 s | 1.055 s | 1.269 s |
| Mixed Node package bundle | Go implementation (native) | 0.011 s | 0.005 s | 0.021 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 89 | 89 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 37 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
