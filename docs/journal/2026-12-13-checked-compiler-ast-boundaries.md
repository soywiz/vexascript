# Use the AST types accepted by compiler and editor visitors

JSX expression containers wrap expressions but are not expression nodes. Expression visitors already unwrap each JSX attribute and child. Yield collection also receives the wrapper, so its parameter admits both shapes and unwraps before visiting the contained expression.

Use the existing LSP range helper when converting concatenation to a template. Cross-file hover and definition validate the returned ambient declaration class before accessing it. Union iteration collects element types only after resolving each member, so it can return early on a noniterable without asserting that a nullable array contains values.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
