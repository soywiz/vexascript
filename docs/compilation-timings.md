# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **checks passed, bootstrap incomplete** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 6.088 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 5.045 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 5.461 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 16.745 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| VexaScript (TypeScript implementation) generated compiler sample | 1.122 s | passed | Compiled and ran sample.vx |
| esbuild (Go API) generation 1 | 0.200 s | passed |  |
| esbuild (Go API) generation 2 | 4.471 s | passed |  |
| esbuild (Go API) generation 3 | 6.448 s | passed |  |
| esbuild (Go API) bootstrap | 11.355 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample | 1.390 s | passed | Compiled and ran sample.vx |
| VexaScript (native Go implementation) bootstrap | 0.074 s | pending | Self-hosted compiler failed: /tmp/vexa-native /workspace/vexascript/compiler/analysis/Analysis.ts:24:28 - error MYL1000: Unexpected token ',' after statement 24 export type { AnalysisIssue, AnalysisSymbol, AnalysisSymbolKind, AnalysisValueType } from "./model";                               ~ Compilation failed for /workspace/vexascript/cli/cli-bin.ts |
| Typed single file benchmark | 7.148 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 5.891 s | passed | Five builds per backend with byte-identical artifacts |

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
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.415 s | 1.190 s | 1.706 s |
| Typed single file | Go implementation (native) | 0.009 s | 0.009 s | 0.021 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.068 s | 0.930 s | 1.452 s |
| Mixed Node package bundle | Go implementation (native) | 0.008 s | 0.006 s | 0.021 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 75 | 75 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 36 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
