# Live edits to imported types

The quickest reproducer uses two visible documents. Open an interface with a
`name` field and a consumer returning `user.name`. Request completion immediately
after the dot, change the declaration to `email` without saving, then discard
the edit. Keep the consumer version unchanged throughout. The shared LSP
transcript also puts a named re-export with two renames in between.

## What failed

- Refreshing diagnostics alone reused the consumer's previous analysis.
  Touching the consumer was an unreliable test because its imports could
  still have the same cache key. Both servers now track files read for an
  open consumer and discard affected analyses on open, change and close.
  A TypeScript request that saw an edit while loading imports retries against
  the new snapshot. The project index exposes the new syntax immediately.
- Navigation could find a re-export while diagnostics reported a missing
  symbol. TypeScript now follows requested named exports relative to each
  forwarding file, preserves the original binding and stops cycles.
- Checking every Go interface as a closed declaration produced false
  positives for `.length` on arrays and typed arrays. Runtime declarations
  can describe fragments of merged types. The additional check applies to
  source interfaces. Go also used to reopen imports to insert a placeholder
  even when a member identifier was already present.
- A synchronously throwing TypeScript resolver could leave its fallback
  promise in the pending map indefinitely. A regression now verifies retry.

## Work measurements

The TypeScript editor cache now shares a parse between import key extraction,
local analysis and resolved analysis. Three synchronous reads and one
asynchronous read across an identical-text edit use one base analysis.
The Go completion probe counts zero import reopenings, down from one.

Profiling pointed to generic callable overloads and parent walks on
single-property queries. Reuse receiver text and substitutions within an
overload list, preserving separate owners for merged declarations. Once an
explicit property is found, inherited index signatures cannot override it.
The 20-overload probe went from 16,028 type-rendering steps to below 2,000.

The sample LSP profiler measured the following work for a newline edit in
`main.vx`. Both examples had clean diagnostics. Timings varied between runs,
so the regression tests bound work and verify the resulting types.

| Sample | Render calls before | After | Render work before | After |
| --- | ---: | ---: | ---: | ---: |
| Zod | 28,458 | 19,424 | 99,764 | 83,353 |
| Hono | 28,428 | 23,521 | 103,821 | 92,425 |

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
