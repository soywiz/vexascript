# Checking imported class and enum aliases

## Reproduction

After applying the workspace edits from `lsp-reference-ownership` at
dc56416e, compiling the renamed consumer failed on `const p: P = new P()`.
Removing the rename, the import mapping and the saved TypeScript sibling
left the same errors. With `import { Point as P } from "./model"`, both
compilers compared the constructed `Point` with the annotation `P`.
The same problem occurred with an enum member and when passing the
expressions to a function. The TypeScript implementation also rejected
a type argument on an alias of a generic class.

The first fix passed the positive assignment tests. A second provider
exporting a different `Point` and `Mode` exposed a false positive.
Using a shared registry keyed only by the original spelling allowed
assignments between those providers. Preserve the source declaration
when collecting imports and retain the local spelling through binding,
construction, member access and diagnostics. Check declaration identity
for different local names and continue checking generic arguments.

The full suite also caught a change in the emitted JavaScript of
`enum-diagnostics-bundle`. The receiver of `Hue[2]` now correctly has
the local name `Hue`, but the runtime metadata was indexed under
`Color`. Use the imported enum declaration when building the local
runtime context. Keep the existing emitted and execution expectations.

## Checks

The shared CLI fixtures `imported-nominal-aliases` and
`imported-nominal-aliases-invalid` cover two aliases of one declaration,
different declarations with the same exported names, and mismatched
type arguments. Both CLIs run the valid entry and print `1 0 1`.
The invalid entry reports the same three assignment failures and three
nested explanations in each CLI and over stdio in both servers.

TypeScript 5.9.3 with ESNext, bundler resolution and strict checks
except property initialization accepted the valid source. Disabling
that check isolates the uninitialized field of the example generic
class. The invalid consumer reported TS2741 on line 3 and TS2322 on
lines 4 and 5.

Each server returned the same 14 workspace edits from the ownership
transcript. Apply each edit separately to fresh source copies, keeping
the saved TypeScript sibling. Bundle every remaining consumer with
each CLI and execute the ES modules. The 27 pairs of bundles matched
byte for byte and all 54 runs produced the expected output.

`go test ./...`, race detection and vet on analysis, editor, modulegraph
and LSP passed. The two CLI sample outputs matched. TypeScript, Go and
the independent esbuild seed reached the same compiler fixed point
`f346ee1fdf359aa562de56d8276558d1e21c21e710a7a493fb31d6eed6ed8c64`
with `pnpm self-host:ci` and `--require-native-bootstrap`. The two
checked compiler bundles were identical and had zero diagnostics.

All 26 completion probes agreed with dc56416e on ordered completion
items and diagnostic messages, including the Drizzle and Zod probes.
The 56 additional reference, rename and preparation checks also matched
across the two implementations.

Repeating the 185-file benchmark from
[the workspace reference journal](2026-12-28-reference-ownership.md)
after the compiler changes retained the gains against b0c7df47.
All 312 results matched across the six alternating process pairs.

| Server | First references ms | Repeated references ms | Rename ms | Field references ms |
| --- | ---: | ---: | ---: | ---: |
| Go baseline | 38.41 | 37.41 | 38.12 | 39.46 |
| Go candidate | 4.12 | 3.57 | 3.78 | 3.76 |
| TypeScript baseline | 350.91 | 2.70 | 2.98 | 5.89 |
| TypeScript candidate | 126.43 | 2.51 | 2.28 | 2.82 |

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
