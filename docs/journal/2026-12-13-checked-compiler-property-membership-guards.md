# Property membership guards

The checked compiler uses a string-literal `in` test to distinguish a program from a readonly array of statements. Both checkers use the known properties of each union member to narrow branches, retaining open or optional properties where they could affect the result. Numeric range membership follows its existing path. Shared fixtures execute both branches and verify the diagnostic on an absent property of the narrowed type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
