# Preserve short-circuit comparison operands

The TypeScript checker evaluated enum comparisons under the correct short-circuit scope. Later control-flow processing revisited the operands outside that scope, reporting a nullable receiver that the left-hand guard had already excluded. Reading the checked operand types keeps the comparison in its original flow context. The negative fixture still reports an unguarded receiver.

The matching TypeScript-source fixture exposed a byte-level difference in an enum wrapper. The Go bundler now uses the same wrapper formatting for a TypeScript dependency reached by a static import. The existing re-export fixture keeps the wrapper used by its secondary module path.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
