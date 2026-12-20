# Keep the declaration index with the editor import graph

Pixi and Drizzle showed slow completion after a change elsewhere in the
document. Resolving imports again looked like a likely cause. In both
samples the session cache reused external declarations on all 14 edits
and ran the import resolver zero times. Nevertheless, V8 profiles showed
extensive AST traversal from `ExternalDeclarationIndex.add` during checker
construction. The editor passed the same declaration trees into a new
index on every edit.

Use the existing compilation index for the lifetime of one resolved
document graph. Replacing imports or invalidating an importer releases
the cached graph and its index together. A global index could retain
unrelated declaration owners across projects. The Go server does not
use this TypeScript index.

The regression test observes index identity across two edits. It then
changes an imported field from `string` to `number`, invalidates the
importer and checks for a new index and a return type error. An initial
object literal example did not exercise the return type check. Reading
the field in a typed function makes the invalidation visible.

## Measurements

For each in-process profile, append a different constant to the same
source 14 times. Mean session analysis time in milliseconds follows.
The type comparison and type rendering work counts were unchanged.

| Sample | Before | After |
| --- | ---: | ---: |
| Pixi | 106.6 | 70.9 |
| Drizzle | 114.0 | 63.9 |
| Hono | 80.2 | 77.2 |
| Zod | 53.1 | 41.9 |

A separate VS Code 1.151.1 run used four fresh Linux profiles in the
order original, updated, updated, original. Each sample received five
distinct edits per profile. The table shows median completion time in
milliseconds across the ten edits for each version. Both versions
reported and cleared the intentional type error and misspelled member.

| Sample | Before | After |
| --- | ---: | ---: |
| Pixi | 255.5 | 220 |
| Drizzle | 248.5 | 157.5 |

## Worker replies for replaced documents

In Chromium, replacing the initial Playground source with a short generic
function sometimes raised `Illegal value for lineNumber`. The outputs and
type diagnostics were correct. A page error trace pointed to the sticky
scroll widget asking for the bottom of a line from the previous text.

Only diagnostics checked the model version after a worker request. Move
this check to the shared client so symbols, folding ranges and other
responses from an old or closed model are discarded. The worker client
test delivers replies out of order and closes a model with folding ranges
pending.

That check passed 20 cycles of changing the text, but a second run under
load reproduced the original failure. Monaco 0.52.2 also checks the
version before awaiting its folding model, leaving a gap after the wait.
The pnpm patch in `website/patches` checks the model and version again
before measuring any lines. Keep sticky scrolling enabled.

### Browser regression check for Monaco upgrades

Run the following inside a scratch Playground after the editor has loaded.
The probe deliberately replaces the text. It uses Monaco's internal
contribution only for this test. Recheck the upstream controller when
upgrading Monaco and remove the patch once the unpatched version passes.

```js
async function verifyStickyScroll(editor) {
  const model = editor.getModel()
  const sticky = editor.getContribution("store.contrib.stickyScrollController")
  const fields = Array.from({ length: 80 }, (_, i) => "  field" + i + " = " + i)
  const longText = ["class LongExample {", ...fields, "}"].join("\n")
  async function restore() {
    model.setValue(longText)
    for (let i = 0; i < 200; i++) {
      if (sticky._stickyLineCandidateProvider.getVersionId() === model.getVersionId()) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error("Missing sticky model")
  }
  await restore()
  const pending = sticky._renderStickyScroll()
  model.setValue("const one = 1")
  await pending
  await restore()
  editor.setScrollTop(420)
  await sticky._renderStickyScroll()
  if (!sticky._widgetState.startLineNumbers.includes(1)) throw new Error("Missing header")
}

verifyStickyScroll(VexaScriptEmbeds.monaco.editor.getEditors().find(
  editor => editor.getModel()?.uri.path === "/src/main.vx"
))
```

The unpatched build tried to measure line 81 after the document shrank
to one line. The patched build passed three iterations, including the
header assertion after each restore.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
