# Project declaration completions

The project completion fixtures stage the TypeScript declarations, packages, and project options used by both language servers. Go resolves DOM globals when the project loads the DOM library and follows the types of chained and nullable DOM expressions.

Imported class and interface declarations can share a name. Treating the first interface export as the value hid the class constructor and its merged members. The Go resolver carries the class and its sibling declarations through their original module scope. That scope also provides the base class for imported static completion. Namespace and structural completions use the same imported declarations.

Accepting every later export as a replacement for a local interface changed the precedence of Zod's declaration re-exports and removed types from inferred schema results. The resolver now prefers a class only when it merges with the interface in the same module. The checked Zod sample exercises the original declaration precedence.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
