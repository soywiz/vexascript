# Member completions across declaration files

Replaying the real files through native Go and the VS Code server exposed
four failures after the first successful member lookup. Requests 56–59 in
the typed completions fixture reduce these to a local package. TypeScript
5.9.3 confirmed the instance fields and methods. Vexa also displays a
constructor in its class completion lists.

* React and React Router returned five Location fields in TypeScript.
  Go added eleven browser fields. Identify a module interface before
  merging runtime declarations by name. Component attributes also need
  alias comparison in the declaring scope, including an optional array.
  The JSX regression exercises both accepted and rejected elements.
* Drizzle's optional SQL receiver lost its constructor and member ordering
  when a union had only one concrete branch. Keep the class list intact.
* Pixi returned empty lists for app.ticker and app.renderer.events in Go.
  Saving just the merged interface's origin loses names imported by a
  different contribution. Retain the scopes of both fields and parents.
  Resolve named imports and inline import types relative to their own files.
  The resulting 19 and 17 ordered items match the bundled server.

## Checking cost

Correcting scope alone left the Pixi median repeat near 150 ms. In a
16-request CPU profile, exportedDeclaration accounted for about 34% of
samples including callees. Inline imports repeatedly followed the same
re-exports. Reuse the per-analysis lookup cache for namespace hits and
misses. Keep namespace exports separate from private declarations and
partition by request rank. The modulegraph test exercises both boundaries.

Seven alternating pairs of fresh native processes compared with 06657c2c
gave Pixi medians of 337 vs 272 ms on opening, 157 vs 91 ms on repeats,
and 272 vs 204 ms after a full-document edit. Drizzle and Kysely opening
medians increased from 199 to 214 and 206 to 212 ms. Repeat with the
final build before drawing conclusions. All 5,591 tests passed with both
backends enabled.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
