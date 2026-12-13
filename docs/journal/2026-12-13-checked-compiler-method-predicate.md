# Preserve type predicates on class methods

TypeScript now retains a class method’s predicate when it constructs the callable type for a member. The shared case uses that predicate to narrow the argument to a union of classes and checks that the inferred member type exposes the same return mismatch in both compilers.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
