# Check the next member and the selected overload

The three properties on PublicUserSchema.shape were correct after
3ed17882. Following each with a dot exposed another discrepancy.
The Go server classified the enclosing mapped field as a type alias
before resolving its index. The resulting 67, 93 and 51 items for id,
name and role had the wrong order or signatures. Resolve the indexed
receiver in its declaration scope first. Classification alone fixed id
and name but left nine signatures on role with an unevaluated enum map.
Specialize the indexed generic receiver before listing inherited methods.

A separate check on UserPatchSchema.shape exposed an overload bug. In
the Zod sample, UserSchema.partial().required({ id: true }) must preserve
the eight unselected optional fields. The first overload takes no
arguments. Go kept its return type even when a mask was passed. Recheck
the interface overloads when the first fixed signature cannot accept all
the supplied arguments. Preserve the existing rest-parameter path.

Picking the right overload left nested wrappers around anonymous object
types. Restricting name preservation to the outermost field was
insufficient. Recursively render the projected generic arguments, retaining
the declared interface name and bounding recursion. Preserve the empty
structural type as a generic argument. Render an empty object property as
object, as the TypeScript implementation does.

Requests 67 and 68 reduce these failures to a typed field and a two-field
mask in the archive declaration package. Both failed on the previous Go
binary and had matching responses from the TypeScript server and the
corrected Go server. TypeScript 5.9.3 confirms the inferred wrappers and
the masked key. Its ordinary completion list omits the computed
`~standard` member. The Vexa servers include the edit for bracket access.

## Local reproduction

Use the versions and the stdio setup in the preceding projection journal.
The extra Drizzle requests insert reads of name and age and their
metadata above adultAda. In Zod, insert one access above the parse call
for each schema property followed by parse and one read of
UserPatchSchema.shape.name. Each probe starts with a fresh process. For
the prefix run, advertise the workspace watcher, request completion before
the identifier, type one and two characters, backspace, then restore the
original document. Compare the five ordered responses and diagnostics.
The local scripts and JSON are kept in temp/chain.

```sh
node temp/chain/official-full.mjs
OUT=temp/chain/final node temp/chain/replay-diagnostics-full.mjs
python3 temp/chain/finalproof.py temp/chain/final
OUT=temp/chain/final-prefix node temp/chain/prefix-full.mjs \
  query params pixi ticker react router opt sql drizzle zod \
  id data insert select parser code label role named string age ageId patch
python3 temp/chain/finalproof.py temp/chain/final-prefix
```

## Timing method

Use the seven-round procedure in the workspace import latency journal
on the same worktree. Compare the original three positions with fc655f03.
For the five corrected positions, use the saved native executable from
the first working projection fix, before optimizing. This avoids measuring
how quickly an empty result was returned. The earlier executable still
expanded the alias chain twice, rebuilt identity mappings on every key
and visited unrelated siblings on a single-key read. The comparison
includes subsequent correctness changes. Alternate order, use five fresh
pairs per position and check identical ordered responses across binaries,
repeats and edits. The measurements include open-document analysis on
the first request and full-text didChange on edits. No watcher is enabled.

```sh
export SERVERS=base,go REP=3 EDITS=3 BENCH=1
BASE=$PWD/temp/chain/base-go TRIALS=7 OUT=temp/chain/timing-original \
  node temp/recovery/replay.mjs drizzle kysely pixi
BASE=$PWD/temp/chain/pre-opt-go TRIALS=5 OUT=temp/chain/timing-projections \
  node temp/recovery/replay.mjs id data select insert parser
python3 temp/recovery/summarize.py temp/chain/timing-original
python3 temp/recovery/summarize.py temp/chain/timing-projections
```

## Results

All 46 pairs matched exactly. Values are median milliseconds for first
response, repeated request and full-text edit. The historical import
improvement held across the original positions. Differences under
1.5 ms here are too small to interpret as improvements.

| Original position | fc655f03 | Current |
| --- | --- | --- |
| Drizzle users | 162.51 / 53.82 / 140.08 | 163.66 / 52.71 / 138.65 |
| Kysely selectFrom | 174.03 / 52.18 / 149.06 | 173.19 / 52.36 / 148.09 |
| Pixi renderer | 217.43 / 53.17 / 153.40 | 217.12 / 53.76 / 154.55 |

| Corrected position | First working version | Current |
| --- | --- | --- |
| users.id | 210.50 / 90.94 / 181.97 | 180.97 / 66.47 / 152.50 |
| users.id._ | 863.68 / 121.95 / 842.75 | 511.48 / 76.97 / 490.63 |
| users.$inferSelect | 236.74 / 81.65 / 211.54 | 188.13 / 63.61 / 164.46 |
| users.$inferInsert | 1120.58 / 391.91 / 1038.89 | 265.18 / 85.94 / 229.54 |
| PublicUserSchema.shape | 490.12 / 60.12 / 444.29 | 195.39 / 57.33 / 168.90 |

The metadata request is still the slowest on full-text edits. Repeated
requests on the unchanged document are substantially cheaper. The local
first-working executable has SHA-256
`f09041b6a1e71f799056e10ff77b4952bed788d33cf526c6542a738d77d62bf3`.
It is an intermediate build. Its measurements are distinct from the
committed fc655f03 baseline.

The new implementation won all five pairs in all three measurements for
each corrected position. All 32 full probes matched on 1,043 ordered
completion items. The seven matched diagnostics were unused-import hints
on React Router and Pixi. The 23 prefix sequences matched across 115
requests per server, including restoration of the original document.

## Compiler bootstrap and a separate inference issue

The compiler's active type parameter names now use an explicit
`Set<string>` when combining local and enclosing scopes. The unannotated
version passed tsc and produced the same JavaScript, but the native checker
inferred `Set<unknown>` for this combination. The first bootstrap run
therefore failed the checked compiler stage. The annotated run passed
both checkers with zero diagnostics. The TypeScript, Go and independent
esbuild seeds reached the same fixed point,
`897e9bd76bf03ee8dca36de087fea01c5811b77a1300ccb4e80fd42668376027`.
The first Go bundle also matched byte for byte. Sample execution and the
Monaco syntax comparison passed. The VS Code server bundle was identical
before and after the annotation.

This reduced example exposed the inference difference on fc655f03 and
61ea9c1e. The [named array follow-up](2026-12-28-named-array-callbacks.md)
fixes the underlying issue and removes the explicit type argument.

```ts
class Collector {
  private readonly scopes: Array<Set<string>> = []
  private consume(values: ReadonlySet<string>): number { return values.size }
  collect(local?: ReadonlySet<string>): number {
    const values = new Set([...this.scopes.flatMap((scope) => [...scope]), ...(local ?? [])])
    return this.consume(values)
  }
}
console.log(new Collector().collect(new Set<string>(["S", "T"])))
```

With `bundle --platform node`, VexaScript TypeScript accepts the sample
and prints 2 when run. Official TypeScript 5.9.3 also accepts it in strict
mode. Go reports MYL2008 at consume. Changing the field annotation to
`Set<string>[]` or passing the flatMap result directly to Set succeeds.
Changing only runtime array signature lookup to recognize named arrays
still failed in a temporary build. The explicit type argument fixes
the compiler source without changing array rules across unrelated code.
The isolated files and logs are under temp/chain/scopes-class*.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
