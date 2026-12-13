# Call and member code actions

Six shared call-action requests cover argument additions, parameter type changes, full signature rewrites, explicit diagnostic codes, and required and optional JSX props. Four shared member-action requests compare workspace edits for local, imported and generic class declarations.

Native arity diagnostics cover the full function call in the editor. The JSX checker derives required props from the component declaration and preserves optional type annotations on destructured props. The language server uses these types when inserting props and uses the assignment or call to infer the type of a newly created member.

The 475-case semantic audit and 92 focused protocol and TypeScript tests pass.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
