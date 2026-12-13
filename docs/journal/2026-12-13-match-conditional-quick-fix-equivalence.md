# Preserve evaluation in match and if-chain quick fixes

The existing match conversions can change a value in two ways. A subject match tests literal patterns with `Object.is`, so translating `==` drops coercion and translating `=== 0` changes how negative zero matches. Selecting a member as a subject can also change the number of reads. Reversing a match into an ungrouped `if` can attach a following operator or `else` to the last branch.

Both editors keep the original conditions in a condition match when the comparison cannot become an equivalent subject pattern. The reverse conversion uses `is` for subject patterns and groups the resulting expression where surrounding syntax can bind to it. A nested `if` arm receives a block to preserve its `else` boundary. The conversions are available in VexaScript documents. Subject matches with member or call expressions and matches with branch-local bindings require a separate lowering to preserve their evaluation and scope.

The shared fixtures check edit ranges and text in both implementations. The LSP transcript exercises a match inside an operand and verifies language-mode selection. A compiled runtime fixture compares before and after results for coercive equality and an arithmetic expression.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
