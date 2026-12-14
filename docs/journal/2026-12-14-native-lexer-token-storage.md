# Native lexer token storage

The Go parser reads tokens from a compact buffer with 32-bit source positions and separate comment and template metadata. It reads a token's kind, text, or boundary position directly when it needs only that field. Sources whose offsets exceed the compact range use full token storage.

Nine paired fresh processes after one warm-up emitted identical bundles on the frozen compiler input.

| Mode | Wall time before | Wall time after | Peak RSS before | Peak RSS after |
| --- | ---: | ---: | ---: | ---: |
| Transpile only | 0.932 s | 0.866 s | 229.6 MiB | 221.9 MiB |
| With VexaScript checks | 1.395 s | 1.355 s | 432.2 MiB | 349.0 MiB |

A separate seven-pair series measured checked wall time of 1.617 s before and 1.416 s after. The confirmation series found a smaller time difference and a 19.3% reduction in checked peak RSS.

Allocation profiles attributed about 301 MiB of a 648 MiB checked sample to tokenization. A chunked full-token buffer had similar checked peak memory and variable elapsed time. The first compact prototype reconstructed full tokens for every parser lookup and raised elapsed time from 1.442 s to 1.630 s with checks. Direct field access recovered that cost. Raising the Go garbage collection threshold increased checked peak RSS from 426.8 MiB to 501.3 MiB in that series.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
