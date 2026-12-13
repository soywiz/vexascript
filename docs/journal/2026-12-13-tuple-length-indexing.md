# Indexed tuple lengths

The TypeScript analysis test for a generic tuple's length accepted the call when its inferred type was unknown. Assigning the result to an incorrect numeric literal or to a string also passed. The shared CLI regression now checks a successful two-element tuple and the diagnostic for assigning the length of a one-element tuple to the literal type `2`.

Generic inference already retains tuple arguments given as array literals in TypeScript. Indexed access lacked a `length` property for tuples and arrays. TypeScript now reports a numeric literal for a fixed length and `number` for an array. Go retains the array literal's positions for tuple and readonly array constraints and resolves the same member during generic result substitution.

Retaining tuple positions for every constrained array literal caused the Zod sample to spend minutes expanding nested inferred types. Removing the broader indexed-record lookup did not resolve the slowdown. Limiting tuple construction to results that project the parameter through indexed access restored the sample runtime while preserving the literal length checks.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
