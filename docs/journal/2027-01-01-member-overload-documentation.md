# Keep method documentation tied to the selected overload

## Reproduction

In a declared class, mark one of two overloads with `@deprecated`. Call
the numeric and string variants next to each other, then call the numeric
variant again. Reverse declaration order and repeat. Compare semantic
modifiers, hover, signature help and definition at each use.

The original TypeScript server keyed the modifier by receiver type and
member name. It marked all calls when the first signature was deprecated.
The native server followed the last binding for a local class and the first
method for an interface. Both could navigate to the first declaration
regardless of the arguments. Even with the correct signature in hover,
an undocumented method could receive documentation from its sibling.

## Investigation

The unused TypeScript diagnostic helper initially suggested a missing native
warning. Both stdio servers returned clean diagnostics. The browser test
also explicitly excludes MYL3003. The old helper and its private test
were removed. The shared transcript checks the absence of warnings along
with the actual modifier. The package semantic token test still checks
the exact range of the deprecated call.

Fixing the tag pattern alone missed fields, primary constructor parameters
and interface properties. Go retained only an identifier for some of these.
Keep the declaration for documentation and derive its name for navigation.
The empty triple-slash case also showed that an empty normalized comment
must allow an earlier nonempty documentation block.

Checking hover alone missed the independent first-name lookup in navigation
and the single signature returned for a declared class. The fixture therefore
asks for all four features. The package case uses a package manifest and
a real declaration entry because an extensionless relative import of a
standalone declaration file did not resolve in the baseline.

The checked bootstrap caught a second failure in the native compiler.
Calling a method through a local variable, as the LSP does with
`process.getBuiltinModule`, selected the right overload but then looked up
the variable declaration for its return type. The result was `function`.
Reading the method signature from the callee also covers aliases. The
`method-overload-alias` fixture checks two correct assignments and rejects
the two swapped return types. The editor code also uses the concrete
comment type and the existing resolver context with a required cache.
The checked builds could not narrow the previous indexed and intersection
types consistently.

## Implementation and verification

The TypeScript checker indexes selected calls by callee identity. Consumers
that already have the expression avoid a positional scan. Go binds the
chosen declaration at the individual use after checking the arguments.
Neither backend needs a second overload search in the highlighter. When
a selected method lacks documentation, its siblings cannot supply it.

Run the shared CLI tests with VEXA_GO pointing to a freshly built native
CLI. The `lsp-member-documentation` case includes an unsaved edit that
removes the tag and checks the next semantic token response. Keep the
existing inherited, repeated and package token cases alongside this one.
Use pnpm 10 as in CI. With pnpm 11, both CLIs failed an unrelated fixture
because the package manager wrapped the no-package error code in brackets.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
