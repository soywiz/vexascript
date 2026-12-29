# Merged interfaces in receiver blocks

The eight explicit member positions returned 556 identical ordered completion
items. Asking for a new statement inside the Graphics block exposed a gap.
TypeScript offered 116 methods and Go offered 75. Comparing the names by kind
isolated 35 methods from merged interfaces in the class hierarchy and five
callable properties. TypeScript also exposed a static method on the instance.

Both Go lookup paths now visit the merged interfaces after the concrete
hierarchy so a base class override still wins. The implicit binding retains
the field's declaration scope. Completions, hover and signature help use
the same callable signature for a projected function property.

Treating every callback as a method exposed another discrepancy in the
optional render hook. Removing optionality in a mapped type also removed an
explicit null. Keeping null alone failed because rendering the field before
projection had already dropped the callback's grouping parentheses. Direct
identity mappings can keep the original scoped member and remove undefined
without losing that grouping. The portable receiver fixtures cover both a
callable property and a nullable callback.

The installed VS Code extension now checks inherited methods and excludes
the static one. Both servers return the same 115 method names. Checking names
alone still misses differences in generic signatures. The initial comparison
found 40 differences in the displayed types. Go now reuses the class signature
renderer for bare methods and passes type arguments through the whole chain,
including the interface merged with each base. TypeScript keeps declared
aliases, constraints and defaults when they are independent of substitutions.
The portable fixture checks that a method parameter can shadow a class
parameter. Both displays preserve punctuation inside string literals.

The last thirteen mismatches were whitespace, but two items still lacked
call snippets. TypeScript classified an overload union as a variable even
when the first signature provided the method label. The kind and detail now
use the same overload selection. Receiver members at equal lexical distance
sort by name. Applying that ordering to ordinary class bodies also changed
constructor and template completions in the shared protocol corpus, so the
new ordering is confined to receiver blocks and extensions. The entire
ordered set of 115 method items now matches over stdio, including snippets,
commands and sort keys. The installed extension checks the same signatures
and insertion text.

This comparison deliberately separates method items from the rest of the
list. Field types still differ, and TypeScript omits properties from
interfaces that extend a mapped type over an inline relative import.
The ambient DOM symbols also differ between the two unfiltered lists.

Two attempts to run the installed extension stalled at the first Hono edit.
Focusing the editor before undo left the shortened member in the buffer.
The benchmark now reverts the specific URI after checking that the initially
clean document still has the version produced by the test. A single revert
was also occasionally ignored under load. A bounded retry checks the version
before each attempt and verifies the text and dirty flag before the next edit.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
