# Resolve standard constructors in inheritance and instance checks

Standard values such as `Error` have both a constructor value and an interface for instances. The TypeScript implementation now uses the base constructor signature for `super` and keeps the base value in the emitted JavaScript. The Go checker recognizes the same constructor in `instanceof` and resolves the narrowed instance's properties from its standard declaration. The shared cases verify identical JavaScript and rejection when the string error message is returned from a number function.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
