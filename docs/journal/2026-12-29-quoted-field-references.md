# Quoted field keys and repeated reference searches

Searching for an interface property used to miss typed initializers,
arguments and indexed reads when the source used quotes. Both language
servers agreed on three locations in the two-file example. The spelling
`typed["balance"]` and the three quoted literal keys bring the total to
seven. A second local field has three independent locations.

The shared `lsp-quoted-fields` transcript exercises definition, prepare
rename, references and rename. Keep the range inside the delimiters.
Resolve the receiver or contextual type before accepting a match.
The unrelated object, a string value and `typed[key]` must stay untouched.
The change addresses single-line static string keys on typed structural
fields. A runtime expression in brackets has its own binding.

An initial Go probe still returned three references after accepting string
literals. Looking for a Go `string` missed the parser's `lexer.Text`.
The source range determines the edit span even when the decoded spelling
and the original text have different lengths.

## Repeated arguments

A cached syntax tree still left the TypeScript server resolving a
function's import and parameter type for every object argument. Cache
the result, including a failed lookup, by bound callee and argument
position within one file's search for a single field. The cache expires
with the search so an editor change cannot reuse a stale declaration.
A spelling-only cache would conflate shadowed functions. The work test
uses two different parameter types with the same field name and a
shadowing function parameter. Increasing the number of calls from
one to twelve must leave the number of model session lookups unchanged.

For the stdio benchmark, use the model from `quoted-fields` and a view
importing `read` with 120 lines of `console.log(read({ balance: 3 }))`.
Open the view and model under a watched root. Request references on
the interface property including the declaration seven times. Compare
five pairs of new processes per backend, alternating the order with
af98468f. All 140 replies agreed on the same 122 ordered locations.

Medians in milliseconds on the Linux Cloud machine. The repeated column
uses the median of requests two through seven in each process.

| Server | First before | First after | Repeated before | Repeated after |
| --- | ---: | ---: | ---: | ---: |
| TypeScript | 1662.92 | 565.85 | 822.35 | 25.57 |
| Go | 56.04 | 49.09 | 2.60 | 2.32 |

The measured TypeScript gain applies to these repeated argument lookups.
The smaller difference in Go is within the observed timing variation.
Keep timing thresholds out of the regression tests.

## Editor checks

In a fresh VS Code profile, requesting rename from the indexed read
produced seven edits. Applying them preserved the delimiters, the unrelated
object and the dynamic key. Searching again found seven references to
the new name.

The browser worker initially returned “Cannot rename this symbol” for
the same indexed access. The worker asked the local binder to prepare F2
even though the edit request used the workspace resolver. Using the same
resolver for both operations let Chromium rename the declaration, quoted
initializer, indexed read and dotted access. An unrelated object with the
same property kept its original name.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
