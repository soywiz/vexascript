# Checking member completions beyond the first matching label

The Zod sample offered `parse` on both servers, but comparing every LSP item
revealed a missing inherited member, a quoted label and a property that
inserted a call. Hono had all 23 labels even while type arguments in method
signatures were becoming `any`.

The TypeScript server needs the file that declares `extends core.Base<T>` to
interpret `core`. Looking only in the file imported as `core` misses a base
exported through `export *`. Follow the requested name through the typings
index and scope the lookup to the declaring file. This keeps member lookup
and navigation on the same path.

In Go, reading the inferred value type expanded aliases and made a callback
property look like a method. Use the interface declaration for the item kind
and specialize its annotation with the receiver's type arguments. Parent
fields come first in the record shape, so keeping the first occurrence of a
property could show the inherited type after a redeclaration. Both servers
also need to exclude method-local type parameters from substitution. While
contextually checking a handler, prefer the declared generic default or
constraint until inference provides an argument.

Applying the fallback to every argument made the Go viem sample run for over
eight minutes. Its baseline took about ten seconds. A stack trace pointed to
the contextual object property lookup expanding conditional and indexed
types before the object could supply its own type arguments. Build a separate
scope for the callback, keeping object inference on its original path. The
existing viem sample covers this workload in the full suite. Restricting the
change to callbacks restored its original run time in a separate replay.

The shared `lsp-typed-member-completions` fixture uses a small declaration
package. It checks the complete edits for `form.da` and `form?.da`, including
replacement of a partially typed key with a suffix. Accepting both items in
Monaco confirmed that the dot is removed only for ordinary access.

Replaying the real samples over stdio produced matching labels, item kinds
and insertions for all 63 Zod members and 23 Hono request members. The detail
strings still differ for 23 Zod items and two Hono items. For example, the
two analyzers preserve different layers of Zod's nested aliases. Compare
the detail fields separately from the insertion behavior on future runs.

## Workspace collisions

The five acceptance checks passed in VS Code when the small fixture was the
workspace. Opening the same file with the repository as the workspace lost
both quoted edits. A separate sample declared an unrelated class named
`Schema`. The workspace scan guard inspected local declarations correctly
but overlooked imports wrapped in an export statement. Unwrap those before
scanning the workspace for a class or enum. The shared fixture now includes
that unrelated file, which reproduced the failure on TypeScript alone.

## Repeated requests with text edits

The new bracket edit on Zod's `~standard` exposed a performance regression.
A single item with a source range prevented reuse of the whole list even
when the cursor and source were identical. Reuse the full list for this
exact request, retaining the range guard for prefix and suffix changes.
The server test counts analysis requests and checks the updated replacement
range after shortening the identifier.

With four fresh TypeScript server processes per version, each making nine
repeat requests at `PublicUserSchema.parse` after the initial completion and
diagnostics, the local median fell from 26.5 ms to 2 ms. The full response
was identical across the two versions. The first repeat could still wait on
import analysis, so this measurement describes typical repeated access.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
