# Preserve iterator and callback type scope

An iterator previously kept an imported union's display name but lost the scope needed to expand it during a type assertion. Retaining the element's origin on the binding fixes assertions to union alternatives. The direction checks reuse ordinary assignment with both declaration scopes.

Using those scopes also exposed missing class-to-object assignability in Go. Both checkers now compare public instance fields, including generic fields on inherited constructors. The TypeScript checker previously accepted a static-only property through an instance. The negative fixture checks inaccessible and static fields alongside an inherited field with an incompatible type.

The Go callable checker used the non-null assertion helper on an entire function annotation. This stripped `null` and `undefined` from the function's result when they appeared after the arrow. It now keeps those alternatives and checks primitive union results, including wrong return expressions and optional fallthrough.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
