# Initialize project globals that have module dependencies

A file listed in `globalSymbols` can also be explicitly imported, or can import
other modules from its own directory. The CLI bundle gives these files a module
initializer and runs it before the entry body. Named imports and implicit global
references then use the same runtime values. Files with no module dependencies
can still be emitted directly in the entry module. In `assume` mode, explicit
imports remain ordinary imports.

The TypeScript emitter now uses the filtered ambient declarations when preparing
the runtime seed for a global module. Including that module's own declarations
in the seed treated a single function as an overload. Imported aliases also now
retain the constructor behavior of their original class. Class names are kept
out of the fallback that infers an imported extension property from its name.

Shared fixtures cover aliases, original names, globals with relative imports,
and explicit imports in `assume` mode. Additional shared cases verify automatic
awaiting for ambient Node functions and definitions in unsaved workspace files.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
