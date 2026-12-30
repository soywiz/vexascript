# Navigating from declarations to references

## Reproduction

Open the repository root and `samples/pixi/utils.vx`. Invoke Go to
Definition on `addTo`, on the plus sign in `operator+` and on the
constructor property `x` of `Vec2`. Repeat from uses in `html.vx`.
Check both the reference list and the next navigation request.

The extension method had working Find All References coverage, but Go
returned no definition on the declaration. VS Code needs a single result
covering the cursor to invoke its alternative definition command. Returning
the extension's own name range lets the editor handle that choice.

For operators, a text search for `operator+` misses infix uses. Searching
for every plus also finds arithmetic inside the implementation. The
checker already records the selected overload. Compare its source and name
range, then report the operator token at the call site. Looking up the
declaration by name alone lost the distinction between unary and binary
minus. The cursor now selects the declaration range in the syntax tree.

## Why a single letter delayed subsequent requests

The native server exceeded a 20 second timeout looking for `Vec2.x` with
the repository open. Restricting the same probe to the Pixi directory
returned ten locations in 1 ms. The byte filter admitted almost every
source file, including those containing `export`. Loading all of their
package declarations blocked the next request on the same connection.

Follow local import and re-export edges before checking candidates.
Both backends resolve the graph for the current request, including edits
to open files. The Go disk cache stores unresolved module specifiers with
the watched source. Clearing the index drops both. Resolving each edge with
the full package resolver still spent time looking up unrelated packages.
Sharing project settings and limiting resolution to local modules removed
that work. A visited set bounds traversal through cycles.

TypeScript originally found four locations from the property declaration
and six from the consumer. Reuse local bound references for bare reads and
load the imports of matching consumers to infer the receiver of `center.x`.
Sorting all locations by URI changed the established order of importers in
`lsp-reference-ownership`. Merge implicit and explicit reads in source
order within the declaring file.

## Checks

- The shared class-field transcript covers an aliased constructor, a
  different class with the same field, a closed importer, a draft that
  replaces the import, and restoration on close. The Go tests check
  unrelated key lookups, a cycle in an unsaved re-export and invalidation
  after a disk change.
- The operator and extension transcripts cover both navigation directions,
  changing the operands to numbers, and queries with declarations omitted.
- With both Pixi documents open, the expected counts including declarations
  are ten for `Vec2.x`, five for `Container.addTo` and three for
  `Vec2.operator+`. The bare `x` of `Container` and `orb.x` belong to
  different receivers. A query on the field should leave `addTo` usable.
- The VS Code middleware displays an indeterminate status message after
  500 ms and releases it on completion, failure or cancellation. The
  client clearing that message says nothing about server-side cancellation.
- Keep archived extension-host drivers outside Node's test naming patterns.
  An ignored `vsix-test.cjs` under `temp/` was picked up by the full suite
  and failed to import the VS Code API in plain Node.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0 and Go 1.27.5
