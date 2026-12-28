# Preserve element types through named array callbacks

## Failure and diagnosis

The [checked bootstrap regression](2026-12-28-masked-package-overloads.md)
also affects user code. With an `Array<Set<string>>` field, collecting
the spread result of `flatMap(scope => [...scope])` into a fresh Set
produced `Set<unknown>` in Go at 61ea9c1e. Passing it to a parameter of
type `ReadonlySet<string>` failed with MYL2008. The TypeScript backend
and TypeScript 5.9.3 both accepted it. Spelling the field as
`Set<string>[]` also worked in Go.

A temporary Go overlay traced the callback parameter and the spread.
The parameter was already `any` before the Set constructor inferred its
element. The built-in array callback lookup handled bracket syntax only.
Reusing the assignment check for named arrays missed cases with ambient
Array declarations. Consulting the ordinary runtime member lookup fixed
both named forms but still lost aliases in two of ten reduced builds.
The declared receiver retained `Groups<string>` while the checked type
had the resolved array. On a callback parameter the server could then
fall back to unrelated global suggestions.

## Fix and regression coverage

Go now shares array receiver resolution across runtime member lists,
callback signatures, predicates and accumulators. Use the declaration
scope for the element when available, and the checked type for aliases.
Local class and interface declarations can shadow the built-in names.
Ambient interfaces can augment them. Tuple member lookup stays separate.

An early attempt used any resolved array when the original spelling
was different. This passed the ten array variations but broke the
question-kingdom browser build in the full suite. Tracing its
`as const` tables showed literal tuples alongside wider `string[][]`
and `number[][]` types. Using the latter for destructured forEach
arguments caused four false positives. Require an actual type alias
declaration before following this fallback. The positive regression
also passes string and numeric direction literals to narrow parameters.
The original sample is unchanged.

The compiler source again infers the type of `activeTypeParameterNames`.
The shared named-array-callbacks tests exercise mutable and read-only
arrays, optional local scopes and a wrong target element. Both CLIs
produce the same JavaScript and print `2 3`, `3`, `up`, `down`, `1` and
`-1` on successive lines. Both report
MYL2008 with `Set<string>` for the incompatible `ReadonlySet<number>`.
Strict TypeScript 5.9.3 accepts the positive input and reports TS2345 for
the negative one. Typed completion requests 69 and 70 cover the alias
receiver and callback parameter. The official language service confirms
the `Set<string>` callback parameter and `has(value: string)` signature.

## Local validation

Node 22.22.0, pnpm 10.28.2, Go 1.24.0, macOS arm64. The shared cases run
through the public CLI and LSP fixtures.

```sh
go build -o dist/vexa-go ./cmd/vexa
export VEXA_GO=$PWD/dist/vexa-go
node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test \
  --test-name-pattern 'named-array-callbacks|array-spread|flat-map|ambient-array-annotations|readonly-arrays|lsp-typed-member-completions' \
  cli/parity.test.ts
go test ./...
go test -race ./internal/editor ./internal/lsp ./internal/modulegraph ./internal/analysis
pnpm cli vexa testFixtures/sample.vx
"$VEXA_GO" vexa testFixtures/sample.vx
go build -o dist/vexa-esbuild-bootstrap ./cmd/vexa-esbuild-bootstrap
pnpm self-host:ci --go "$VEXA_GO" --esbuild-bootstrap dist/vexa-esbuild-bootstrap \
  --require-native-bootstrap
pnpm test
```

All 30 directed tests passed. Ten local builds tested both target types
with mutable, read-only, bracket and alias spellings. Twelve more tested
inline and named predicates, rejected member access and seeded reduce.
For all 22 cases both backends agreed on status, errors and emitted code.
The original reduced class now prints `2` and emits identical JavaScript.
The Go tests, race checks and both sample executions passed.
The three bootstrap seeds reached the same fixed point,
`897e9bd76bf03ee8dca36de087fea01c5811b77a1300ccb4e80fd42668376027`.
Both checkers reported zero diagnostics. The first native bundle matched
the TypeScript bundle byte for byte.

The local stdio harness in temp/setfix covers eleven additional array
positions, including aliases. Both servers returned the same 283 ordered
items and no diagnostics. They agreed on 678 items across 55 requests
while typing, backspacing and restoring the original text. The 32 package
probes in temp/chain still matched on 1,043 items and seven unused-import
hints. All 23 package edit sequences matched on 1,305 items across 115
requests per server.

The final full suite passed all 5,595 tests, including the checked and
unchecked question-kingdom browser bundles. No tests were skipped.

## Latency check

After the suite, repeat the [five projection probes](2026-12-28-masked-package-overloads.md)
on the same worktree. Compare the saved native binary from 61ea9c1e and
the corrected binary in alternating order with five fresh pairs per
position. All 25 pairs returned identical ordered items. Each cell gives
the median first request, repeated request and full-text edit in ms.

```sh
export SERVERS=base,go REP=3 EDITS=3 BENCH=1
BASE=$PWD/temp/setfix/before-go TRIALS=5 OUT=temp/setfix/timing \
  node temp/recovery/replay.mjs id data select insert parser
python3 temp/recovery/summarize.py temp/setfix/timing
```

| Position | 61ea9c1e | With array fix |
| --- | --- | --- |
| users.id | 206.11 / 77.76 / 178.16 | 203.90 / 75.85 / 178.08 |
| users.id._ | 570.50 / 88.88 / 546.50 | 569.64 / 88.40 / 552.19 |
| users.$inferSelect | 214.45 / 72.85 / 189.01 | 213.94 / 73.57 / 189.28 |
| users.$inferInsert | 292.72 / 98.12 / 264.93 | 290.25 / 100.34 / 254.69 |
| PublicUserSchema.shape | 224.05 / 69.94 / 193.74 | 224.28 / 66.58 / 193.25 |

First-response medians moved by at most 2.47 ms. Edits to the column
metadata query still take the longest. Its median rose 5.69 ms while the
insert model edit fell 10.24 ms. These five pairs per position do not
establish a consistent change in speed.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
