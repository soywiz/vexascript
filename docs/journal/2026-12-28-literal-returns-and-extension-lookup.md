# Check literal returns and reuse the extension receiver

## Literal return diagnostics

The new projected field tests prompted a CLI check. The native compiler
at 69377f98 emitted a bundle for the whole invalid literal-returns
fixture. The TypeScript implementation reported eight MYL2015 errors.
A simpler comparison used the same field on either side of four
declarations, with a matching and a mismatching literal return. The
discrepancy also occurred on a plain generic interface. This ruled out
an error specific to mapped type expansion.

Go restricted return checking to a list of supported types. The existing
assignment logic already understood literals, but could only run after
the contract and the actual value both passed this filter. Reuse the
literal classifier in that filter. The first attempt caught the four bad
returns but rejected an explicitly const-asserted value. The checked
expression had widened to string while its member retained the literal.
Use that narrower value for the return check. When a tuple fails, retain
matching contextual literals in the displayed tuple. Format an optional
target like the other assignment diagnostics.

An unannotated `const exact = "mono"` is widened to string by both Vexa
implementations in this return context. TypeScript 5.9.3 keeps the
literal. The shared positive test uses `as const` to exercise the existing
literal-preservation contract. This change leaves general binding
inference alone.

## Verification

Run the new shared cases via the built CLI and the native executable.
The valid file prints `mono -1 b true`. The two bundles match byte for
byte. The invalid file now exits with status 1 and identical diagnostics.
For the official comparison, copy each .vx input to a .ts file and run
the following command separately on each one.

```sh
node_modules/.bin/tsc --target esnext --module esnext --moduleResolution bundler \
  --strict --skipLibCheck --noEmit temp/projection/literals/invalid.ts
```

TypeScript 5.9.3 accepted the positive input and reported eight TS2322
errors on the negative one. A second matrix covered twelve matching and
twelve mismatching targets, including negative numbers, booleans,
literal unions, aliases, a conditional, an array and a tuple. The
official checker accepted the positive matrix and rejected all twelve
bad returns. Both Vexa implementations agreed on the emitted output and
on all twelve error messages and ranges. The eight reduced field builds
also agreed. Reproduction scripts and logs are under temp/projection.

## Extension lookup

The [projection changes](2026-12-28-projected-receiver-cost.md) reduced
work on document changes. The first timing comparison also exposed a
repeat-request regression on column metadata, from 92.42 to 147.27 ms.
A 24-repeat profile attributed 16.54% of CPU samples to checking
extension eligibility. Each candidate caused the same resolved receiver
to be scanned for top-level nullish types. Build a single predicate per
request and share it between the visible declarations and auto-import
candidates. Nothing survives the request.

The profile covers the public `lsp --stdio` entrypoint. The uninstrumented
timing run uses the repository root without a watcher. Alternate the old
and new binaries over five process pairs per position. Each process
opens one document, requests completion, repeats it three times and
sends three full-text edits with another request after each edit.
Check order and content on every response. Use the median of each
process's repeats and edits, then the median across process pairs.
The baseline executable is from 69377f98.

```sh
export SERVERS=base,go REP=3 EDITS=3 BENCH=1
BASE=$PWD/temp/projection/prev TRIALS=5 OUT=temp/projection/final-timing \
  node temp/recovery/replay.mjs id data select insert parser
python3 temp/recovery/summarize.py temp/projection/final-timing
```

## Results

All 25 pairs returned the same ordered items. Medians in milliseconds
show first request, unchanged repeat and edit, in that order.

| Position | 69377f98 | Final |
| --- | --- | --- |
| users.id | 207.83 / 81.87 / 178.21 | 202.02 / 77.79 / 172.20 |
| users.id._ | 568.01 / 92.38 / 551.08 | 228.75 / 91.96 / 212.39 |
| users.$inferSelect | 217.30 / 77.51 / 194.53 | 219.58 / 76.01 / 188.46 |
| users.$inferInsert | 289.43 / 102.06 / 269.97 | 293.79 / 101.87 / 251.12 |
| PublicUserSchema.shape | 222.15 / 72.64 / 191.43 | 210.90 / 69.38 / 182.55 |

The column metadata query took about 60% less time to open and 61% less
time after edits. The repeat regression disappeared. Differences were
smaller elsewhere. The first request for insert and select was 4.36 and
2.28 ms slower respectively. Five pairs are insufficient to establish
a trend at that scale.

All 5,599 tests passed without skips, including the two new cases through
both backends. Go tests, race checks on analysis, editor, LSP and module
graph, the two sample CLIs and all three checked bootstrap paths passed.
The receiver change preserved ordered items and diagnostics on all 64
full queries and all 55 edit sequences from the preceding journal.
Machine and tools were the same as for the projection checks.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
