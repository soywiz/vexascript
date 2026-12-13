# Resolve re-exported types and contextual callbacks

The checked TypeScript module graph now visits local re-exports and propagates their declaration context through the same path as imports. The cache key includes re-export paths and names so edits invalidate the relevant context. The shared project re-exports an interface twice before extending it in a source file.

An imported namespace can share a name with a type alias. Returning the namespace object for the value also caused the checker to reuse that object in type annotations. The checker now resolves the alias in annotation positions, including when an import renames the binding.

The TypeScript checker already resolved named callable interfaces for direct invocation. Contextual callback inference now uses those signatures as well. Go preserves the annotation scope of a call signature's parameters so callback bodies can resolve their members. Shared inputs compare the result of running a valid callback and report the same error for an incompatible field assignment.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
