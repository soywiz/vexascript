# Monaco completion latency and argument navigation

## Investigation

The WebAssembly feasibility test exposed an expensive path in the TypeScript
worker. Even on a six-line document, each member completion checked the
entire workspace for extension members. Export discovery asked for an
analysis session for every file, including the bundled ECMAScript, DOM and
VexaScript declarations. The worker recreates its resolver for each request,
so the per-request session cache could never help the next keystroke.

An initial experiment retained the three runtime analysis sessions. This
reduced repeated requests to about 36 ms, but kept full semantic graphs
alive and still checked every editable file. Reusing the whole resolver
across requests would also preserve closures over an old workspace. The
worker's revision counter is local to one snapshot.

The index now reads top-level declarations from syntax alone. It keeps
only the last snapshot's file paths, source strings, import aliases and
plain export records. Each request checks current content, including any
unsaved active editor text. It rebuilds changed records and removes paths
that disappeared. Import mappings are compared separately so an alias
change cannot silently reuse the old import specifier. Actual semantic
requests still get a fresh context. Tests check reuse, same-length edits,
removals, moved files, alias changes and extension metadata.

## Browser measurements

I compared production worker bundles from `414738d1` and this change in
Chromium 156.0.8078.79 on Linux x64. Three fresh browser processes per
revision ran the same Monaco model and the site's LanguageWorkerClient
over local HTTP with cache disabled. The small test used the shared
`member-completions/union-members.input` fixture and checked for `resize`.
The first request includes worker creation and local downloads. Repeated
requests used the same cursor six times. Four edits changed a comment
and requested completion again. Four type edits alternated between a
valid assignment and an invalid one, publishing the returned markers.
Numbers are medians across the three runs, using each run's median for
repeated operations. They exclude loading the Monaco shell and drawing the
suggestion list.

| Operation | Before (ms) | After (ms) |
| --- | ---: | ---: |
| First correct completion | 1,469 | 1,042 |
| Repeated completion | 417 | 22 |
| Completion after editing | 382 | 23 |
| Report or clear a type error | 11.1 | 11.2 |
| Completion after editing only an imported file | 381 | 19 |
| DOM member completion | 386 | 45 |
| Hono sample, first `param` suggestion | 1,934 | 388 |
| Zod sample, first `parse` suggestion | Missing | 1,592 |

Each package was opened once per run in the already running worker after
the DOM example, with Hono first. The old Zod request took 3,618 ms and
returned no suggestions. This result cannot serve as a baseline for a
correct completion. Large workspaces still have substantial initial latency.

The real Eleventy playground also ran its bundled sample, rendered a canvas,
showed the expected console output and offered both coordinates of an
imported Point. A temporary string assignment produced the number diagnostic
and restoring the original text cleared the markers. The first UI probe
read the loading indicator before results arrived. Waiting for a suggestion
row made the check deterministic.

## Package completions

The initial browser harness mapped package names directly to declaration
files. Both versions missed Hono's `param` and Zod's `parse`. Supplying the
installed packages under virtual `node_modules` and letting the resolver
read each package's metadata restored Hono in both versions. Adding Zod's
`.d.cts` files alone still left its completion list empty.

The browser worker collected the external declarations but dropped their
locations and omitted the declarations from the completion request.
The desktop server supplied both. Sharing the session options between the
two restored `PublicUserSchema.parse` in the browser. A reduced regression
case uses an imported factory whose return type is an external interface.
A bare function without its import was a poor reproduction because its
identifier remained unbound.

The final browser check loaded the installed declarations and sample
sources into virtual files. Hono returned 23 suggestions including
`context.req.param`. Zod went from zero suggestions to 62 including
`PublicUserSchema.parse`. Both examples returned zero diagnostics.
These checks cover the worker with files supplied by the harness. They
do not establish that the playground can install arbitrary npm packages.
See [the VS Code report](2026-12-20-zod-indexed-access.md) for the
separate desktop measurements.

## Navigation

Clicking the first letter of `count` in `console.log(count)` selected
`console.log` in the DOM declarations. Moving two columns into the same
identifier found the local declaration. The previous column was treated as
a possible member location before local lookup. Hover had the same bug.
Definition and hover now restrict lookups to the cursor column when the
analysis already binds a symbol there. Adjacent columns remain available
in unbound positions. The shared `lsp-call-navigation` transcript reproduced
the mismatch using a local class, without DOM declarations. Go already
returned the correct location and hover. Both backends now agree.

## Checking the browser worker

The website typecheck still requested Vite types after the migration to
Eleventy. Removing that dependency exposed missing text module declarations,
unsafe index accesses and an unused TypeScript copy of the site's JavaScript
content loader. Its public types now live alongside the runtime module.

The worker also opted out of type checking. Typing each request by feature
revealed that workspace diagnostics received an object without the expected
`getSessionForFilePath` method. They now receive the same resolver as other
language features. In all three Chromium runs, calling a missing method on
an imported class produced the expected error. Adding the method in the
dependency alone cleared it.

Checking a fresh source copy then failed on the missing generated embed
manifest. `pnpm --dir website typecheck` now prepares the small support
modules before running TypeScript, without requiring an earlier website
build. Both the clean copy and the existing checkout passed.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
