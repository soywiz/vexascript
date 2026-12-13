# Member access diagnostics in optional chains and assignments

Go treated a failed property access on a nullable interface as `any`, which suppressed checks on the rest of the optional chain. It now looks for the property in the non-null type and preserves an unknown result when lookup fails.

TypeScript visited an assignment receiver once for readonly validation and once to compute the assignment target type. An invalid property before a computed index therefore produced two identical diagnostics. The readonly check now uses the child types collected when visiting the target.

Both checks run against shared source fixtures. The CLI snapshots include the affected property names and source ranges.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
