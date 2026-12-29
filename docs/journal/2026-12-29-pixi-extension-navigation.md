# Receiver navigation and signature help in Pixi

## Reproduce the mismatch

Open the repository root in VS Code. In `samples/pixi/html.vx` compare
`addTo(stage)` inside a Graphics block with `..addTo(stage)` on Text.
Completion offered both methods, but Go had no definition for the bare
call. TypeScript sent the cascade to an unrelated `View.addTo` in
`view-utils.vx` and typed `..position` as a number from another project's
`main.vx`. A standalone project did not reproduce that collision.
The identifier resolutions already selected Container in the full
workspace. The editor lost that choice while looking up a name again.

The TypeScript editor now reuses the checker's extension receiver map
that lowering consumes. Follow the selected declaration's source location
and preserve the distinction between the inherited `ObservablePoint`
property in the cascade and the `Vec2` extension inside the block.
In Go, preserve the declaration name on implicit bindings. Adding a name
alone fixed the jump but left the hover as a result type without parameters.
Resolve both forms of the call through the same invocation signature.

## Keep the declaration and its return type together

Testing an explicit `this` return alone hid a second bug. An unannotated
extension with no return statement still showed `any` in Go. Function
analysis now writes the inferred result back to the exported declaration.
The editor and bundler share import handling and copy each declaration
before applying a local alias.

TypeScript's display string dropped the optional marker in the parameter
help for `roundRect`. Use the declaration for parameter labels and retain
the concrete receiver for `this`. A method on Graphics itself passed while
the small inherited `paint(width, height?)` example returned Box in place
of Child. Preserve the receiver as class lookup crosses the intermediate
unexported base, just as interface lookup does.

## Regression checks

- The shared `lsp-inherited-extension-navigation` transcript exercises
  implicit, cascade and explicit calls, a property, a competing extension,
  optional parameters and both annotated and inferred returns.
- Run `samplePerformance.cjs` as described in the VS Code README with
  `VEXA_SAMPLE=pixi/html` against both backends. Check the definition,
  hover, signature, snippet and missing-member diagnostic together.
  The installed extension reported `void` for the original sample and
  `Container` when the extension explicitly returned `this`.
- In clean profiles, both backends agreed on all 291 annotations in the
  twelve read-only examples. Switching Go → TypeScript → Go in one window
  preserved seven references and four annotations.
- One macOS run lost an undo while editing a copy of the sample. The
  source equality assertion caught the partial identifier before the next
  edit. A new profile passed with the same VSIX and unchanged files.

Separate probes still found two differences. Go picked the deprecated
`fill` overload for a single color argument and had no signature help
for `app.renderer.resize` even though both definitions pointed to
`AbstractRenderer.d.ts`. Check these independently of extension binding.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
