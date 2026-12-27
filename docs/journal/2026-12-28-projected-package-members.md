# Keep declaration scopes through mapped projections

Five requests diverged on fc655f03. Use the existing Drizzle sample and
complete immediately after the dot in `users.id.name`. In separate buffers
insert one of `users.id._.data`, `users.$inferSelect.name` and
`users.$inferInsert.name` above the adultAda declaration. For Zod insert
`PublicUserSchema.shape.name` before the parse call. Leave the suffix in
place. The probes only change the open buffers.

| Receiver | Observation on fc655f03 | Corrected result |
| --- | --- | --- |
| users.id | Different generic arguments in inherited properties | 24 members including Vexa's constructor |
| users.id._ | 16 and 17 members with different types | 17 including dialect, identity and generated |
| users.$inferSelect | Both empty, different diagnostics | id and age are nullable numbers, name is a nullable string |
| users.$inferInsert | Both empty, different diagnostics | Each read type also accepts undefined |
| PublicUserSchema.shape | Go returned three items and TypeScript returned zero | id is ZodUUID, name is ZodString and role retains the enum default |

The official TypeScript 5.9.3 language service on equivalent strict,
bundler-resolution files confirmed these names and types. It exposes 23
column members and omits Vexa's constructor. It also confirms that both
identity and generated are undefined. Official display strings can include
namespaces and elided generic arguments. Compare complete protocol items
between the two Vexa implementations, then use the official service as a
semantic check. Comparing only the two Vexa lists would have missed the
empty row models.

## What failed during the investigation

- Evaluating a conditional by substituting text before selecting its
  literal branch lost the declaring scope of indexes. Keeping the selected
  branch and its bindings together also lets a generic base class test the
  actual configuration inherited from the column subclass.
- Resolving every inherited alias expanded the Pixi render pipes and the
  three table descriptions. Preserving every alias verbatim instead left
  Hono route parameters symbolic. Resolve structural arguments with indexed
  fields in their package, retaining nominal constructors in inherited
  labels. Direct calls still compute their literal arguments.
- Treating all imported interfaces as named changed object assignability
  in Three.js and namespace fixtures. Keep the name at the completion
  boundary. The first attempted recursion guard also blocked the first
  useful normalization of a finite Record key. Allow that pass.
- A CPU profile showed repeated expansion of the entire key domain
  while reading a single projected field. An identity mapping can reuse
  the original field's read type. Reusing the raw member dropped the
  optional marker in the Pixi navigation fixture. Single-key access can
  skip siblings only when no key remapping is present.

## Regression coverage

Requests 62 through 66 of lsp-typed-member-completions use a local
declaration package with a re-exported utility namespace, a masked pick,
a generic subclass, a tuple rest element and remapped optional fields.
The original executables disagreed on the first three reductions and both
returned empty lists for the last two. The shared transcript was extended
only after comparing both servers and the official checker. No existing
response changed.

The local harness uses Node 22.22.0, pnpm 10.28.2 and Go 1.24.0 on macOS
arm64. Build cmd/vexa into VEXA_GO and run the VS Code bundle from
scripts/buildVscodeServer.ts. The replay starts each server over stdio,
opens one versioned document, and compares ordered items and full pull
diagnostics. Local evidence lives in temp/chain, outside version control.

```sh
OUT=temp/chain/real4 node temp/recovery/replay-diagnostics.mjs
python3 temp/chain/evidence.py temp/chain/real4
node temp/chain/official.mjs
```

All 24 requests matched across 741 completion items and seven diagnostics.
The other 19 requests retained their previous complete responses. The
original eight samples still account for 556 items.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
