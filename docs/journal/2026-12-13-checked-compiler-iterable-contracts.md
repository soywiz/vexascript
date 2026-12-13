# Check generators against their declared iterable element type

An iterable return annotation describes what the generator yields. Both checkers use its element type and accept arrays with compatible elements as Iterable arguments. The shared regression checks that both implementations reject yielding a number from Iterable<string>.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
