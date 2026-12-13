# Checked types across value queries and spread elements

Dotted paths in inline type queries need to leave the quoted module name intact. A workspace fixture uses `typeof import("./model.values").defaults.nested.id` to check both resolution relative to the declaration and the literal type of the final property. Resolving the query from the caller is incorrect when the client works in a different directory. The scalar annotation is erased from JavaScript and the module it describes is never executed.

In the Go checker, a standalone spread node carries the type of its operand. An array containing that node previously added an extra level of nesting, so copying a `number[]` could produce `number[][]`. It also made spreading a set infer the set itself instead of its element. Array inference and structural assignment now use the iterable element, while spread arguments continue to carry their operand types for call validation. A return containing a spread uses the inferred array type because its length can vary.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
