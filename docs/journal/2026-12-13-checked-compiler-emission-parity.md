# Match checked and unchecked compiler output

TypeScript class code uses lexical names for unqualified references. A shared fixture imports a function with the same name as a class field, then calls the function in the constructor's default parameter. The bundle runs the imported function on both backends. It also passes a TypeScript shorthand object argument to another imported function. Both compilation modes preserve that object and emit identical JavaScript.

The TypeScript emitter counts distinct runtime signatures when resolving overloads. Repeated copies of a signature from the declaration graph do not generate or require mangled names.

The JavaScript bundler emits TypeScript modules that are reachable only through dynamic imports. The semantic graph also checks those modules when checks are enabled. Shared fixtures verify identical bundles for a dynamic import with a text dependency and matching diagnostics for an invalid dynamically imported module.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
