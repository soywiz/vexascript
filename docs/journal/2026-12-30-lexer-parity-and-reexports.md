# Lexer parity, JSX recovery and forwarded enum values

## Why separate scanners disagreed

The ordinary code path already recognized a regular expression starting with an equals sign. Both template scanners had an extra test for division assignment. They split `/=/` in expression position and reported an unterminated regular expression at its closing slash. Both also remembered the wrong token after a nested closing brace. The new template loops use the last fragment and call the ordinary code scanner. Regex lookahead for a match arm and actual consumption share the same end scanner. The vocabulary in `vexa-ts/compiler/lexer/tokens.json` lists compound operators, with longer matches before their prefixes, and tokens that allow a following operand.

The first character after a slash was insufficient to identify a JSX block end. A regexp such as `/if/` starts the same way. Checking for a complete closing marker fixed this while keeping `{/if}` intact. The JSX name reader also used a single UTF-16 unit for identifiers. It now scans complete code points. Offsets and columns still count UTF-16 units.

A CLI check uncovered two further problems after token ranges were correct. Both parsers recognized uppercase ASCII component names only. Passing `<𝒜/>` to a test factory supplied a string instead of the component. A nested `< />` reached the Go parser with an empty name and indexing its first byte panicked. TypeScript emitted an empty tag. Both lexers now reject missing name segments at the offending offset. Both parsers classify uppercase Unicode letters and dotted component names in their JSX modules.

## Checked compilation

Extracting the token model left the public lexer entry point re-exporting the token kind enum. Go then reported 727 diagnostics across consumers of that enum. The optional-chain narrowing rules were sound. The comparison operand had lost its enum value through a TypeScript re-export. Compiling a TypeScript entry directly or using only an optional parameter did not expose the failure. A VexaScript entry importing a TypeScript consumer with an explicit union with `undefined` did. Local imports now consult the prepared exports of the same provider used to resolve the declaration. Type-only imports stay excluded. See the executable `reexports-narrow` fixture.

## Cost and regression checks

The first split scanned each name twice and copied fragments to make indexed tokens. A local benchmark of the bundled TypeScript lexer on the checker source measured about 13 ms per streaming pass compared with about 8.5 ms before extraction. Using a different operator lookup alone did little. Profiling highlighted name scanning and repeated character reads. The current reader advances directly over a verified single-line span, classifies ASCII identifiers with a small table, and emits one token object in either mode. The shared fixture suite compares the two TypeScript paths, including indices, leading comments, trailing comments and template metadata. It caught the old streaming path discarding comments.

Use the lexer fixtures with both backends and the shared CLI cases `jsx-empty-name`, `jsx-unicode`, `template-regexp` and `reexports-narrow`. Run the full checked bootstrap as well. A lexer-only transcript cannot catch component dispatch, module provenance or compiler fixed-point failures.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
