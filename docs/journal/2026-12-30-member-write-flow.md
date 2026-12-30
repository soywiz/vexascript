# Optional property writes after a guard

## Reproduction

The imported-constructor work exposed a false positive while the compilers
were checking their own sources. A guard returned early for an existing
origin. Initializing the missing origin and then assigning a field on it
produced MYL2004 in TypeScript and MYL2019 in Go. Constructing the origin in
one expression made the bootstrap pass, but left the compiler bug in place.
An isolated state with one optional entry reproduced it without imports.

Checking the reverse order exposed a false negative. Both checkers accepted
an access immediately after an entry was cleared. They also retained a
check on a nested entry when its parent was replaced. Both positive and
negative CLI cases failed on each backend before the changes.

## Shared flow rules

Both flow modules now handle standalone assignments and replay direct
initializations at branch joins. They mask stale facts on the written path
and its descendants within the receiving scope. The other branch can still
use its own guard. A write on one possible path can invalidate a fact even
when that path cannot establish a definite initialization. The TypeScript
scope copy also masks facts that refer to an outer binding of the same name.
Go already keys paths by binding identity.

The first version passed the CLI cases, but testing a conditional reset with
an explicit else exposed a missing join in both backends. A shadowing local
also inherited the outer field type in TypeScript. The negative fixture now
requires a diagnostic inside that scope while allowing a read on the original
receiver after the block.

## Navigation

Go initially kept only the resolved structural type when removing undefined.
The program ran correctly, yet hover showed any and definition returned null.
Retaining the declared member and its module fixed both requests. Repeating
the requests inside the initial guard exposed the same loss there. The shared
transcript checks the field declaration and string type at four sites.

The fixtures cover stable dotted paths and direct writes. They do not prove
alias tracking across calls, computed writes or an arbitrary control-flow graph.

## Local signatures and declaration identity

An apparently missing return hint in the editor initially suggested a refresh
problem. Both servers returned the same nine hints on the guarded member
fixture. Hovering the function instead exposed a different failure. Go showed
the structural `object` label for a parameter declared as `State`. The renderer
now keeps the declaration scope for explicit types while respecting narrower
types at a use site. Operator and ordinary function hovers use the same label
builder in Go, including type parameters and rest parameters.

Checking only the function label missed a second issue. Hovering the interface
itself returned no result in Go and a class label in TypeScript. Looking up
an alias by spelling also made an unrelated parameter appear to be a type.
The two local hover routes in TypeScript now match the bound declaration by
identity. The shared `lsp-local-function-hover` transcript checks 15 locations,
including a shadowing parameter, generic declarations, arrays and calls.

## Explicit object keys and shorthand reads

Probing every column of a small program found that TypeScript showed the
whole object over an explicit key in a typed variable initializer. A missing
declaration was an early suspect, but definition and references were already
correct. Inspecting the checked literal showed the expected field map. The
editor only consulted that map inside JSX. Elsewhere the completion list
fell back to unrelated names such as `eval`. The same contextual fields now
supply key suggestions and hover for a typed initializer. The TypeScript
lookup keeps the exact property under the cursor for both keys and values.

In shorthand syntax the key also reads a binding. The Go hover and definition
providers chose the interface member while references chose the variable.
The same discrepancy appeared in TypeScript for a call argument. Both
editors now leave shorthand navigation to the identifier resolver, while
completion still offers fields during partial edits. The shared
`lsp-local-object-fields` transcript tests two owners with the same field
name, a local of that name, calls and a type change with the document open.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
