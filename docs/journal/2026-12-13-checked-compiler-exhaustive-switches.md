# Exhaustive switches in return checking

Several compiler functions return from every case of a switch on a finite type. The checkers previously required a default clause even when the case labels covered the type. Both now accept a returning switch that covers every literal in the discriminant, including both boolean values and explicit nullish alternatives.

Coverage and control flow are checked independently. The shared regression also checks missing labels, a grouped pair of labels, and a complete switch whose last branch breaks without returning.

One compiler switch obtains its discriminant type from `(typeof TARGETS)[number]`. The Go checker now preserves array const assertions as readonly tuples, including literal element types, so this lookup yields the finite set of targets. The shared tuple case also checks regular array method access and rejects a value absent from the source tuple.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
