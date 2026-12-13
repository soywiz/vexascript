# Type predicates in checked compiler branches

The compiler uses `Array.isArray` on data it has deliberately typed as `unknown`. Both checkers resolved the call but left the value unchanged in the guarded branch. In TypeScript, an interface method returning `arg is any[]` was also reduced through the array suffix before the caller could read the predicate.

The checkers now read the target and asserted type from the selected signature and narrow the argument on the appropriate branch. Runtime predicates come from the standard declarations. The shared regression covers `Array.isArray`, a user-declared predicate, preservation of a known element type, and an invalid assignment inside the positive branch.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
