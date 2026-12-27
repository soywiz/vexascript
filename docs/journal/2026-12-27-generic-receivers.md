# Generic receivers across package declarations

Comparing completion labels alone missed 23 different details in the Zod
sample and two in each Hono route. Compare every completion field and the
returned order. The shared transcript uses small declarations with a fluent
base, a diamond of imports, a mapped alias and a route callback. The compiler
fixture checks a valid chain alongside deliberately invalid assignments.

Passing the name of the child interface to inherited methods repaired
`trim(): this`. It still lost the named arguments in `Envelope<this>`.
Expanding a receiver before each lookup also collapsed structurally identical
configuration aliases. Carry the original named receiver through inheritance,
keep declaration substitutions separate, and expand aliases when the lookup
needs their structure.

In Go, preserving a literal tuple repaired direct `T[number]` projections.
Substituting text inside `Selected<T[number]>` left the query unevaluated.
Project bound arguments inside the alias while keeping declared properties
such as `I["value"]` symbolic. Applying the same projection to every field
changed five Zod signatures. The sixth came from a common ancestor reached
via two paths. Completions now visit local declarations and then bases in
source order, with the first overload winning. Structural record lookup still
uses its original traversal order.

The Hono callbacks exposed different losses. Go widened the first argument
before typing the callback. TypeScript deferred the dependent constraint
along with the return type. Binding that constraint to the earlier argument
preserves each concrete path. Empty structural arguments must also round-trip
as `{}` when the editor uses a printed receiver to specialize a getter.

Profiling the Go stdio server showed that repeated completions were scanning
the workspace for extension imports. Editing one property name also triggered
the full declaration graph and conditional types in Zod. For clients with
file watching, retain a single member list while the text on both sides of
the identifier stays identical. Keep the current parse for importers and
resolve diagnostics against the latest document on demand. A dependency
edit or workspace refresh discards the list. The session test checks actual
analysis reuse and updated edit ranges without a machine-specific timeout.

A fresh, uncached Hono request still accepted a nonexistent method. The
Go missing-member check excluded all package classes. Check a resolved
class with a complete declaration while keeping merged and inherited
types conservative. A negative build fixture exercises both a direct
instance and a getter in a callback. For a missing property, report the
named interface without leaking unresolved declaration parameters into the
diagnostic. The completion details still show specialized arguments.

Drizzle exposed an additional path through a callable interface. Restricting
call inference to trailing callbacks and exact argument counts lost the
whole result of a two-argument call with a third optional parameter.
Eagerly expanding the nested generic arguments then took over 30 seconds in
one probe. Retaining named arguments on opaque package types and visiting
intersection constituents in their original scopes recovered the columns
and inherited members. Complex mapped column details and their ordering
still differ between implementations.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
