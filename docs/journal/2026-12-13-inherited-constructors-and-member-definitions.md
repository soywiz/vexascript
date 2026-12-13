# Follow inherited constructors and member declarations

A default constructor forwards the arguments to its base constructor. Both checkers now follow that chain when validating a call and specialize the generic parameters along the inheritance path. Both CLI fixtures use the same two-hop inheritance hierarchy.

Resolving ancestor annotations initially counted a name from a dependency file as a use of the same name in the importing file. Type annotation resolution now records references from the current document. The shared dependency diagnostics still report genuinely unused imports.

The shared member definition transcript revealed that Go had already resolved a parameter's object alias to its shape, discarding the source declaration before navigation. The checker now retains the original annotation alongside the resolved type. The migrated inputs exercise local declarations, narrowing, imported object aliases, extensions, and package re-exports in both language servers.

Retaining the annotation also lets signature help recover a receiver-function signature earlier. Its synthesized receiver still needs the editor label `this`, even when the general call resolver already has a signature. The existing shared signature-help transcript caught the difference.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
