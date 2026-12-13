# Checked array and tuple returns

The native checker validated primitive returns but could skip element mismatches for arrays and tuples. Comparing a literal tuple now uses the tuple element types in diagnostics. Readonly arrays also use the existing array assignability rule when a function declares a mutable return type.

VexaScript's optional suffix admits `undefined`. The native assignability fast path also admitted `null`; the shared fixtures now check the distinction in an initializer, a function argument and a return value. Explicit unions with `null` still use the regular union checks.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
