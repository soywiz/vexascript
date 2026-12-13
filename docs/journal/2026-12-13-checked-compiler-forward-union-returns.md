# Bind union returns before the declaration body

The TypeScript checker reported that an already guarded `Statement[] | null` result in the ambient declaration loader was not iterable. The same guard worked when the called function appeared before its caller. Tracing the original binder symbol showed that the forward call returned a single named type containing the full union spelling.

Parsing compounds in every binder annotation changed LSP completion details for ambient types and changed member lookup on the browser global intersection. Resolve textual unions where the flow checker needs their constituents. A shared pair compiles a guarded loop over a forward call and rejects applying a number method to its string element.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
