# Preserve package members through resolution and specialization

Looking up an imported class member by its printed type discarded information
needed by the editor and checker. The Go compiler now keeps the declaration
scope while resolving default generic arguments, merged class and interface
members, inherited accessors, namespace exports, and union properties.

Contextual object keys use the declared options even when another inherited
mixin is unavailable to the local checker. Function-valued options contribute
their inferred return types to generic calls. Runtime conversions such as
`String()` use the callable signature in the shared ECMAScript declarations.

The shared navigation transcript checks installed declaration packages and
re-exports. Corresponding TypeScript tests reuse the source fixtures. The
separate JSX transcript also checks nullable property unions, so changing the
presentation of optional option labels does not drop `undefined` there.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
