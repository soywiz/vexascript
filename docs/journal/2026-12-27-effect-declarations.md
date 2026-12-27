# Following a missing completion through package declarations

In the Effect sample the Go server returned three suggestions. The parser
returned a valid prefix of a declaration file on encountering a call
signature inside an object type. That hid later exports including `pipe`.
A fixture checking only the overload would miss this failure. Keep the
following named member and the next top-level declaration in the AST test.

Handling the first overload reached another truncation at `ಠ_ಠ`. Both
lexers now read Unicode code points while retaining UTF-16 offsets. Check
a supplementary character in an identifier, a shorthand template and a
generic constraint. Testing only whether parsing succeeds missed how the
compact type printer merged `𝒯` with `extends`.

The TypeScript server originally returned 341 suggestions. Completing the
structural type exposed type-only interfaces and dropped value aliases such
as `try`. Resolve the bound import against the public namespace re-export.
On the sample, the two servers now return the same 334 entries in order.
Comparing labels and kinds still missed differences in 160 signature details.
Read anonymous signatures with the method parser so newline-separated
overloads and generic constraints retain token boundaries. Preserve quoted
text when formatting empty object types in completion details.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
