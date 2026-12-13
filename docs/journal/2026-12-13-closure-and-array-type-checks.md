# Check lexical captures and augmented arrays

Several compiler visitors create a closure before declaring the local callbacks or state it reads. Both checkers now make those TypeScript bindings visible across the function boundary. The first implementation also allowed these captures in VexaScript sources and broke the shared forward-bindings diagnostic fixture. The rule now follows the language of the source file. The positive fixture runs closures after initialization.

Ambient packages can augment `Array` and `ReadonlyArray` through interface declarations. The presence of those declarations had disabled Go's existing assignment rules even for array literals. The shared fixture applies a package augmentation and checks empty arrays, object elements, readonly arrays and incompatible elements.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
