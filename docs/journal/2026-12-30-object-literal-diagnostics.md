# Keep the declared object shape through checking and completion

## Reproduction

With `interface State { entry: string }`, typing `val item: State = { en }`
produced three errors in Go and four in TypeScript. Completing the key cleared
them all. In contrast, `{ entry: "x", extra: 1 }` was accepted by Go even
though TypeScript reported an unknown key. The same issue affected arguments
and `satisfies`. The two servers now agree on the codes, start positions and
messages in 49 local edit probes. The portable regression cases are
`object-fields-invalid`, `object-fields-context` and
`lsp-object-field-diagnostics`.

## Investigation

- Filtering assignment errors at a variable declaration missed the single
  shorthand case. The parser preserves a possible brace lambda until the
  expected type selects an object. Both checkers now recover in the literal
  visitor after visiting the value. Mixed literals keep their independent
  field errors. A bound value of type `any` or `unknown` is still a binding.
- Ordinary member lookup requires every branch of a union to provide the
  member. Excess-key checking needs only one branch. Go now consults the
  closed field sets only after ordinary lookup misses. Open mapped keys,
  spreads and unresolved computed names need separate treatment.
- Reusing editor-only call context for every CLI call changed untyped
  callback diagnostics. Restricting the extra signature lookup to object
  arguments preserved those diagnostics. The checked compiler then exposed
  five false positives. A Node overload accepted an options object in its
  second signature, and an intersection had lost a named interface to
  `object`. Consider viable ambient signatures together and avoid claiming
  the key set is closed after that loss of information.
- Comparing only initializer diagnostics missed incompatible fields in
  function arguments. Go now uses the same structural assignment check for
  literals in variable declarations, calls and record comparisons. Keep a
  valid nullable assignment next to the invalid one.
- Running the full suite exposed two independent errors in the native
  `question-kingdom` bundle. The widened `kind: string` in the diagnostic
  hid a missing optional field. Tracing the first rejected field showed
  that `Omit` lost optionality through its constrained key projection.
  Preserve the type parameter declaration and copy field modifiers after
  selecting the keys. Use the same declaration scope for method argument
  context and validation so a valid string literal retains its type.
  The handler in `object-fields-context` exercises both mistakes.
- A scope guard in the shared assignment check let an invalid nested
  record through. The initial comparison can have a fully expanded object
  type without a scope. Keep checking those shapes, as covered by
  `finite-record-context-invalid`.
- Treating every constrained projection as an identity mapping kept the
  alias label on a selected member instead of displaying its fields in
  `lsp-typed-member-completions`. Reverting the projection entirely broke
  optional reads in the compiler's own semantic token builder. Keep ordinary
  indexed lookups intact and copy optional fields before adding undefined.

## Module identity

The overload and the handler in `object-fields-context` each refer to a
different exported interface called `Options`. TypeScript combined their
fields. Changing the spelling hid the error. Using the declaration index
instead of looking for bare interfaces fixed ordinary functions. The
remaining two paths were a method constructing an unscoped named type
and an overload retaining its provisional binder signature. The checker
now replaces the corresponding overload by declaration identity and shares
the existing module lookup with the other annotation paths.

In `object-fields-modules`, Go rejected extra keys but accepted a number
for an imported string field. Expanding structural validation to every
imported argument also rejected unrelated non-literal arguments during
self-hosting. Reuse the contextual argument visitor for single-signature
project functions instead. The extra structural check is conservative
when a spread can override fields or a nested object lost its shape.
The Zod sample showed why a list of projected keys is insufficient for
this additional check. The metadata key and value were unresolved
conditional types inside a record. Require a resolved interface before
comparing the fields of an imported literal.

VS Code still suggested both keys even after the compiler accepted the
two valid calls. The call completion path discarded the checker's field
map and looked up the printed type name again. Using that map for every
call lost the optional marker on `antialias` and exposed an extra
`undefined` on `fontSize` in `lsp-package-member-navigation`. Select the
signature once for completion, hover and navigation. Use the field map
for module-scoped interfaces and preserve declared aliases and structural
field order elsewhere. Check both `lsp-object-fields-modules` and
`lsp-object-completions-corpus`.

## CLI follow-ups

`vexa test --test-coverage-lines 0` tried to stat a file named `0` on both
backends. Both runners now embed the same value-taking flags and separate
test roots before discovery. The `test-flag-values` fixture also exercises
an inline option and the separator.

TypeScript enumerated characters from a malformed dependency section and
handed a stub installer package names such as `0@i`. Filtering only the
project loader was insufficient because a second reader in the CLI parsed
the raw manifest again. The project owns section validation and version
selection. Installer actions still check development dependencies, while
runtime preparation excludes them. The `install-invalid-sections` fixture
fails if it reaches its stub installer.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
