# Local editor diagnostic parity

Twenty-two standalone TypeScript diagnostic examples now also run through the two language servers. The shared transcript compares complete reports, including code, severity, data, tags, source, and UTF-16 range.

The strict Go parser still rejects malformed source. The editor can recover a missing variable name before an initializer and a nested JSX tag closed by an ancestor. It reports the parse problem while continuing analysis of the rest of the file. Native switch diagnostics now report the header in the editor and preserve the token underline used by the CLI.

The same audit found missing checks for standard global methods, generic interface inheritance, an unknown operand paired with a known class, and duplicate uninitialized fields. The Go checker uses the ECMAScript declaration for the method signature, avoids redundant assignment errors after the operator diagnostic, and reports both duplicate field locations. The first version treated tagged templates as ordinary calls without the template strings array and reported 93 false arity errors in the compiler's regex sources. Tagged templates now bypass ordinary positional call validation, matching the TypeScript checker.

The original unused-import example checks the editor's unnecessary tag. In a project without Node typings, TypeScript additionally reports the runtime module as unresolved. The shared tagged-binding case stages the existing ambient declarations. The accompanying Node import fixture covers the same binding without that project configuration.

The editor originally parsed TypeScript files through the default VexaScript analysis session. Both the TypeScript cache and its direct recovery routes now use the document extension, so the tagged-template fixture also reaches the TypeScript grammar.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
