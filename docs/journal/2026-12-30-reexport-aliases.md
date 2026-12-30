# Public names in local re-exports

## Reproduction

The shared cases containing `reexport-alias` cover an API, a named re-export using `as`, a star export, and consumers with and without local aliases. Open only the consumer and rename the call to `doubleIt`. TypeScript used to change the original `twice` declaration and its direct consumers. Go refused the edit because the declaration had another name. Neither backend recognized a cursor on the public name in the forwarding file.

The existing reverse import index already found the modules. The problem was which identifier owned the edit. On an equivalent function example, the TypeScript language service followed the public name to the original for definition, but stopped a rename on each side of an explicit alias. Both VexaScript servers now make that distinction. Find References follows the downstream names with a visited set. The shared transcript checks ten positions from the original function, six from the public name, and four edits when renaming either one. Renaming a local alias changes only its own declaration and call.

## Cases missed by the first check

- A function test passed while Go still renamed the class declaration instead of its public alias. Starting from the alias omitted the type annotation. Project types now use the same export traversal as values. Annotation tokens are checked against the resolved type declaration. An initial lookup by imported name picked the wrong provider when two imports both exposed `Vertex`. The selection now keeps the exact import specifier or resolves an annotation via its bound local name.
- VS Code accepted the workspace edits with zero errors, yet TypeScript emitted a plain function call for the re-exported class. Another file importing an unrelated class under the same public name happened to work. The runtime alias table now uses the original declaration name when available. Run both the checked and unchecked cases to catch missing constructor calls.
- The byte comparison initially exposed only a layout difference in the constructor. The cause was earlier in the Go module graph. Static preparation visited imports only, while bundling also visited re-exports. Sharing the dependency selector fixed the constructor but the full suite caught a regression in `reexports-bundle`. The TypeScript backend emits TypeScript dependencies reached only through re-exports directly from syntax. An enum probe confirmed that distinction with and without checks. Preparation now follows re-export edges for VexaScript targets and preserves the raw TypeScript route. The earlier `reexport-navigation` example and the new checked bundles match byte for byte.
- The checked TypeScript bootstrap inferred an unknown path in the new nested return object. Declaring the nullable string returned by the URI conversion explicitly resolved MYL2015.

## Editor validation

Two temporary VS Code profiles loaded the bundled extension, one per backend. Starting with consumers closed, both found the same references. The rename provider applied four edits for the public function, five for the public class, then four for the original function. After saving, the ten references were still present and there were no error diagnostics. Both CLIs ran the saved projects with matching output, including both classes imported under different local names.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
