# Receiver properties from inline type imports

The method comparison passed while fourteen fields were missing in the
TypeScript Graphics block. The absent members came from two augmentations
of a shared interface. Both used a mapped type around a relative inline
import. A two-package reproduction gives each module the same import text,
the same exported interface name and different private bases. Resolving by
the name alone can select the other package's declaration.

The TypeScript loader batches inline heritage and constructor references
by their resolved module. The checker carries the parent declaration's source
scope through substitution. Binding just the imported interface recovered
six fields in Pixi. The other eight required its private or exported bases
in the target file. The shared protocol fixture checks clean diagnostics
and the two distinct optional types on hover.

Collecting inline imports from the entire source initially passed both
the fixture and Pixi. The full suite caught a read of an unused function's
return annotation. The existing selective-loading test instruments that
getter. Limiting the input to selected declarations and their heritage
types removed the read while retaining all fourteen fields.

The same diagnostic request exposed a separate false positive. The checker
had already visited the receiver block correctly. The cross-file fallback
visited it again as a constructor call with one extra argument. Filtering
out the synthetic call still lets the walker inspect every real call in
the receiver and in the block.

The Go reader now specializes inherited fields and uses the getter's type
regardless of accessor order. In TypeScript, checking for an arrow in a
printed type added call snippets to 35 properties whose types included
null. The receiver completion kind now follows the callable type used for
the label.

The installed VS Code extension compares 115 methods and 149 fields in the
Graphics block. Their names, order and insertion behavior agree. Of the
149 field details, 46 still differ in type spelling or alias expansion.
An experiment expanding every Go field before rendering turned several
nominal interfaces into object and discarded callback grouping. That
experiment was kept out of the implementation. Preserve the declaration
and its substitutions when extending property display coverage.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
