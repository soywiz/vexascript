# Check local dynamic imports

The TypeScript checker treated the dynamic import callee as a normal identifier. The code now uses the Promise type for the call and checks its arguments. Both implementations read the common import metadata declaration and report missing properties on it.

The module graph checks the source of a literal local import even when nothing imports the module statically. A shared fixture checks the emitted bundle, lazy execution, and an error in an imported module. The fixtures also cover nested function hoisting and invalid accesses before a lexical variable declaration.

Routing all lazy TypeScript sources through the VexaScript emitter during unchecked builds exposed duplicated mangled bindings in a self-hosted compiler. Unchecked dynamic TypeScript imports continue through the JavaScript bundler. A dynamically loaded VexaScript source needs the language emitter in both modes.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
