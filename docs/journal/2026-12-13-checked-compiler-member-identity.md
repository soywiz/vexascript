# Resolve instance members independently of same-name imports

The TypeScript checker treated every named import as a possible extension property. The emitter inferred a matching extension from each member use, so correcting the checker alone left some ordinary method calls incorrectly lowered. Both paths now use the receiver of the imported extension declaration. The shared cases verify that an ordinary import and an instance method with the same name retain their signatures and runtime behavior. Existing cross-file extension-property cases verify that explicit extension declarations still lower correctly. Standalone transpilation can infer an extension property from an unresolved import when the receiver has no declared member of that name.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
