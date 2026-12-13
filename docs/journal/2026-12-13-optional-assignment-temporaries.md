# Optional assignment temporaries in sibling blocks

Two optional-chain writes in separate sibling blocks produced a duplicate temporary declaration in TypeScript output. Compiling a file with successive `if` blocks that write through `holder?.inner?.age` produced `let $$temp_0, $$temp_2, $$temp_2;`. Node rejected the bundle with a syntax error.

The emitter copies its generated symbol counter when entering a lexical block, while sibling blocks append to the same temporary declaration in the enclosing function or module. Matching only the returned value of the assignments had hidden the code generation difference in Go, which previously emitted an immediately invoked function per write.

Both emitters now choose an unused temporary name in the declaration scope. Go emits the same declaration and conditional assignment as TypeScript. The shared CLI fixture builds the same source as a standalone file and as a bundle, compares JavaScript and source maps, and executes the bundle.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
