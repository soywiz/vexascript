# Differential validation of generated programs

## Reproduction

Run from the root with the pnpm version used by CI. The driver builds its
own native probe unless given `--native path`. This is a separate executable
from the Go CLI used by the editor cases.

```sh
pnpm differential --seed 100000 --count 100000 --jobs 4
pnpm differential --seed 74 --count 1
pnpm build
go build -o temp/vexa-go ./vexa-go/cli
VEXA_GO=temp/vexa-go pnpm differential --replay testFixtures/parity/compiler/regressions.json
VEXA_GO=temp/vexa-go pnpm differential --count 0 --editor 32
```

Each run creates a new directory under `temp/` (or `--out`). Inspect
`report.json`, the first failing snapshot for each category, and the
automatically generated `regressions.json`. Replay the latter with
`--replay`. Review the reduced inputs and retain the failing seeds in
the shared fixture along with a focused test of the correct behavior.
CI replays those seeds and runs a separate generated batch. A seed is
relative to the generator and mutation corpus at that revision.

Fresh Node contexts run only closed, generated programs. The driver bounds
each compiler request and replaces a crashed or stuck child. Identical
JavaScript from multiple emitters needs only one execution. The syntax and
type comparisons use production APIs in persistent processes. CLI fixtures
separately check exit status, streams and files. The TypeScript oracle uses
strict in-memory modules for the common subset, without packages or libs.
The generator evaluates numeric expressions independently of the emitted
JavaScript. VexaScript `int` is compared as `number` only at the TypeScript
boundary. The two VexaScript results must agree on the precise type.

## Investigation

* Reading the textual name in the Go probe returned `T` for a specialized
  type alias and a generic call. That name exists for source navigation.
  The checked expression map contains the resolved type in both cases.
* The first numerical oracle assumed unbounded JS arithmetic for bitwise
  subexpressions. Both compilers correctly applied signed 32-bit arithmetic
  when both operands were integers. Tracking the type in the independent
  expression evaluator fixed the oracle. The JS printers still disagreed
  on grouping after lowering. The emitted child now applies associativity
  after its precedence is known.
* Comparing only the first differing JSON path allowed empty input or a
  parser error to replace a formatting or emission failure during reduction.
  Reductions now preserve the diagnostic class and availability of outputs.
  Expected runtime results are tied to the original expression, so those
  failures retain the original seed rather than a different computation.
* Go dropped the entire editor AST after common malformed statements.
  The editor parser restores the failed statement's context, advances to a
  boundary and keeps surrounding declarations. Strict compilation still
  rejects invalid input. Check diagnostic snippets at operand boundaries,
  including when subexpressions have grouping parentheses.
* A broader type audit found missing template substitution, a lost literal
  in remapped keys and missing-member errors after discriminant narrowing.
  Treating every inline object as closed also rejected callback parameters
  inferred from an open generic constraint. This broke the compiler's own
  imported declaration collector. Preserve the shape when flow analysis
  selects a particular record and keep index signatures open.
* The first full Go parity pass found seven regressions. Three diagnostic
  transcripts needed the full expression in the editor even though the
  CLI points at the first token. Three completion transcripts depended on
  repairing a missing statement at the cursor. An existing partial tree
  alone no longer implies that this statement survived recovery. A switch
  after an early return also needs to select the explicit case from the
  declared variants. All seven original expectations now pass.
* A literal-preserving generic can legitimately return `42` when the
  widened TypeScript type is `number`. Retain the exact TypeScript type as
  well. Accept only the observed literal or its base, rejecting other
  literals. The 24 inputs in `testFixtures/parity/compiler/advanced.json`
  exercise this and several other generic, narrowing and overload cases.
  Their formatting checks caught a second issue. Template types retain
  their spelling in the AST, whereas runtime templates need the fallback
  formatter. The native formatter can use the parsed type name unless a
  comment or fused assignment token needs individual handling.

## Measurements

The first 1,000-case pilot had 398 affected inputs, including formatting
differences. After fixes, seeds 0 through 9,999 passed. The larger run started
at 100,000, ended before 200,079 and skipped 79 duplicate sources. All 100,000
distinct inputs agreed in 116.339 seconds on this machine. Of these, 78,554
were valid with execution checks and 21,446 were invalid. The 57,069 checked
by official TypeScript and the 7,156 sample mutations are overlapping subsets.
Editor projects are counted separately. The initial regression replay
covered 18 compiler cases and six projects, with 336 editor requests.

These results apply to the generated grammar. Separate targeted checks of
generic declarations, real packages and interactive edits remain necessary.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5, TypeScript 5.9.3
