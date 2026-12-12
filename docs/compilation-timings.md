# Compilation timings

Local checkpoint on 12 December 2026 with Go 1.25.5.

## VexaScript JavaScript self-hosting

Status: **checks passed, bootstrap incomplete** on linux x64 (6.18.64, AMD EPYC 9V74 80-Core Processor, Node v22.24.0).

| Stage | Wall time | Status | Result |
| --- | ---: | --- | --- |
| VexaScript (TypeScript implementation) generation 1 | 6.082 s | passed |  |
| VexaScript (TypeScript implementation) generation 2 | 4.965 s | passed |  |
| VexaScript (TypeScript implementation) generation 3 | 4.016 s | passed |  |
| VexaScript (TypeScript implementation) bootstrap | 15.222 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| VexaScript (TypeScript implementation) generated compiler sample | 1.427 s | passed | Compiled and ran sample.vx |
| esbuild (Go API) generation 1 | 0.313 s | passed |  |
| esbuild (Go API) generation 2 | 5.840 s | passed |  |
| esbuild (Go API) generation 3 | 4.971 s | passed |  |
| esbuild (Go API) bootstrap | 11.331 s | passed | fixed point 17a0f49b8b6e8528a13407f9a2ab4d115b99b5bd788886c5e69165e323750852 |
| esbuild (Go API) fixed point compared with TypeScript | 0.000 s | passed | Both series produce identical VexaScript bundles |
| esbuild (Go API) generated compiler sample | 1.074 s | passed | Compiled and ran sample.vx |
| VexaScript (native Go implementation) bootstrap | 0.017 s | pending | Self-hosted compiler failed: /tmp/vexa-native-baseurl /workspace/vexascript/cli/cli.ts:143:39 - error MYL1000: Expected ')' 143   const semanticValidation = (async (): Promise<boolean> => {                                           ~ Compilation failed for /workspace/vexascript/cli/cli-bin.ts |
| Typed single file benchmark | 5.292 s | passed | Five builds per backend with byte-identical artifacts |
| Mixed Node package bundle benchmark | 5.869 s | passed | Five builds per backend with byte-identical artifacts |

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
| Typed single file | TypeScript implementation (bundled JavaScript) | 1.026 s | 1.005 s | 1.102 s |
| Typed single file | Go implementation (native) | 0.007 s | 0.004 s | 0.011 s |
| Mixed Node package bundle | TypeScript implementation (bundled JavaScript) | 1.211 s | 0.997 s | 1.276 s |
| Mixed Node package bundle | Go implementation (native) | 0.012 s | 0.008 s | 0.013 s |

## Shared fixture inventory

| Corpus | TypeScript cases | Go cases |
| --- | ---: | ---: |
| CLI and protocol | 73 | 73 |
| Lexer | 58 | 58 |
| Repository console samples | 42 | 36 |
| Runtime integration | 33 | 33 |

The parity job reports CLI, lexer and runtime results. The test job reports console sample results.
