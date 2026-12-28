# Follow projected values through the next member

## Investigation

Starting at 69377f98, opening the directory of each sample as the LSP
workspace exposed ten mismatches in 21 new stdio probes. At the repository
root, unrelated test projects also contribute auto-import extensions.
Use both roots to distinguish a missing built-in from an extra extension.

- Go knew the checked primitive but tried to list members of a conditional
  or indexed expression such as `T["dataType"]`. This dropped Number
  methods on `users.id._.data` and String methods on `users.id.dataType`,
  `users.$inferSelect.name?.`, `users.$inferInsert.name?.` and a reduced
  conditional alias. Use the checked primitive with nullish parts removed.
- Resolving a conditional mask on `UserPatchSchema.shape.id` must retain
  the nested interface names. Looking only at the enclosing mapped field
  changed member ordering and all 50 details. Unwrapping
  `PublicUserSchema.shape.role` also left eleven unspecialized signatures.
  Eagerly expanding every bound argument fixed those but broke six direct
  controls for generic methods and properties. Follow bindings back to
  the projection before specializing. A direct call retains its alias.
  The TypeScript checker now evaluates finite quoted key domains after
  substitution even when parentheses surround the union.
- A type parameter can have the same spelling as a property or a callback
  parameter. Go rewrote the label as the type. TypeScript also rewrote
  optional labels and omitted the optional read type. Preserve the label,
  distinguish conditional branches and show the optional property type.
  The official 5.9.3 service reports `T?: string | undefined`.
- At the wider workspace root the TypeScript server boxed a string for
  library members but used the literal or nullish union for extension
  search. Use the same primitive for both lookups, boxing only for
  built-ins. The shared test checks the actual auto-import edit.

## Cost of substitution

A Go CPU profile of `users.id._.data` with six edits attributed 37.79%
of cumulative CPU samples to argument substitution. A trace logged 2,793
resolutions of the column name on one request. A single record text
uses the same parameter in many indexed expressions. Resolve each bound
identifier once within that substitution. Each call has a separate cache
so it cannot capture another scope, recursion guard or document version.
Copy unchanged source spans directly when rewriting type names.

The local profiler uses a Go build overlay on cmd/vexa and samples
allocations through pprof. The original process allocated an estimated
2,142 MiB across open plus six edits. Reusing the argument alone brought
this to 812 MiB in an exploratory run. The complete patch measured 882 MiB.
These are cumulative allocation estimates. They do not measure peak
resident memory.

## Reproduction and validation

Use Node 22.22.0, pnpm 10.28.2 and Go 1.24.0 on macOS arm64. Build
cmd/vexa into VEXA_GO and run the VS Code server from
scripts/buildVscodeServer.ts. The shared fixtures include typed member
requests 71 through 80 and the literal auto-import request. No prior
response was replaced. TypeScript 5.9.3 confirms the members on all ten
reductions and the thirteen additional package accesses. It can display
a named mapped alias where VexaScript shows its concrete fields.

The local harness and logs are in temp/projection. The first pair below
uses the sample directory. The previous 32 package positions and eleven
array positions use the repository root. Every edit trial checks the
original document, one character, two characters, backspace and restore.

```sh
OUT=temp/projection/new-probe node temp/projection/probe.mjs
OUT=temp/projection/new-edits node temp/projection/edits.mjs
python3 temp/projection/audit.py new-probe new-edits real edits all all-prefix
```

All 64 full responses agreed on 2,053 ordered items. All 55 edit sequences
agreed on 3,625 items across 275 requests per server. The 43 previous
queries and their diagnostics were unchanged. Full-document checks
included seven matching unused-import hints on the previous samples.
All 5,595 tests passed without skips. The 30 targeted tests, Go tests and race checks passed. Both sample CLIs
produced identical output. All three self-host seeds reached
`4e0a9faf78432f8f43717c3832a1598e9c6864968b1cf55fcb95d4bddf1eb4d0`.
Both checkers reported zero diagnostics and the first native bundle
matched byte for byte.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
