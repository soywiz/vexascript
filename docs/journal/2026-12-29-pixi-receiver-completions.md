# Pixi receiver completions and cascade diagnostics

## Reproduce the edit

In `samples/pixi/html.vx`, leave the complete call in place and type a
second statement on the next line. Testing just the original call missed
both failures. Run the VS Code test from `plugins/vscode/README.md` with
`VEXA_SAMPLE=pixi/html` for each backend. The test edits the document in
memory, checks the snippet and additional edits, then undoes the change.

- Inside `Graphics(). { … }`, `roundRec` should offer `roundRect($1)`. The
  Go checker already understood the full call. The editor lost the scope
  of the implicit receiver and skipped bindings without a source name.
  Record that scope and use its visible members, including extensions,
  with normal access checks and the concrete return type for `this`.
- After `Text()..addTo(stage)`, `..addT` should offer `addTo($1)` once.
  Following parents by name in the caller's class table stopped at a base
  that the caller did not import. Completion now follows the same chain
  of declaring scopes as extension lookup. The shared fixture uses an
  unexported middle class and an extension on its base.
- After `document.body..appendChild(app.canvas)`, the next operation
  `..appendChildUNEXISTANT()` should report MYL2004 on the identifier.
  The Go runtime lookup used to lose the distinction between an unknown
  shape and a definite miss. Only report a miss after checking the whole
  hierarchy, index signatures and extensions. The shared transcript
  also checks normal dot access and clearing diagnostics after an edit.

## Negative lookup pitfalls

The first attempt exposed two false positives. TypeScript rejected
`document.body..toString()`. Resolve inherited Object methods from the
runtime declarations without adding prototype names to `keyof`. The
first full suite also caught Go rejecting `window.AudioContext` in
Question Kingdom. Stripping `& typeof globalThis` too early made Window
look closed. Preserve the intersection through aliases and project to
the interface only for member lookup. The regression includes direct
access, an alias and a regular Window property.

## Declaration loading

Profiling the TypeScript Pixi session with counters around LocalVfs showed
9,839 stat calls for 1,574 paths. A missing candidate was probed again
through fileExists, and multiple importers revisited the same declarations.
After sharing pending probes per traversal, the same profile counted
1,816 calls for the same 1,574 paths. Both runs made 706 file reads.
These counts measure filesystem work. They do not predict editor latency.

Full and selective imports now share graph construction. Parse the program
and extract triple-slash references together from one revision. Separate
virtual filesystems, discard failed reads and expire negative probes with
the traversal. Tests cover simultaneous readers, revision changes and
explicit invalidation of a dependency shared by two importers.

## Testing the installed extension

The first macOS extension run lost the Go process before the provider
registered. Byte comparison passed while `codesign --verify` failed on
the staged executable alone. Replacing the binary by renaming a fresh
file in the same directory preserved its signature across rebuilds. The
hard-link regression checks that the old file stays intact.

In fresh VS Code profiles with the universal VSIX installed, both servers
returned identical snippets and details without adding an import. In a
separate temporary copy of Pixi, typing each prefix character by character
and accepting the first automatic suggestion placed the cursor between
the parentheses. Supplying the arguments left zero errors. Triggering
suggestions manually during the initial automatic request had left the
prefix unchanged in an earlier run. Check automatic acceptance separately
from querying the completion provider.

The installed VSIX passed the eight editing scenarios on both servers.
With `VEXA_HINTS_ONLY=1`, all 291 hints across twelve files agreed on
position, kind and label. No error diagnostics appeared during those
read-only runs. The backend switch test retained the seven references
and identical annotations across Go → TypeScript → Go. Only macOS arm64
ran natively. All seven packaged executables matched their build outputs.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
