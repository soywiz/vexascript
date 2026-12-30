# Diagnosing a member access on a void pipeline topic

## Reproduction

In the second `Graphics(). { ... }` block of `samples/pixi/html.vx`, append
`|> %.addTo(stage)` to `addTo(stage)`. The extension in `utils.vx` has no
return statement. Go accepted the second call and showed `addTo: any`.
TypeScript reported MYL2004 on the second method name.

The implicit receiver and the imported extension were the initial suspects.
Both servers already reported `(other: Container) => void` on the first
call and `void` on the topic. A local extension with an empty body reproduced
the mismatch, as did a direct `finish().toString()` with no pipeline.
The Go member checker lacked a definite miss for a receiver whose entire
type was `void`, `null` or `undefined`. Its fallback to `any` also explained
the hover. Using the existing missing-member path fixes both surfaces and
keeps nullable unions on their separate optional-access path.

## Conditional branch order

The first checked Go build then reported nine errors in the compiler
itself. The failing optional accesses came from conditional expressions.
Both checkers selected the second branch when the two types were mutually
assignable. Consequently, `ok ? dynamicValue : undefined` lost the `any`
branch while the reversed expression kept it. Both checkers now preserve
`any` before comparing assignability. The same compiler graph went from
nine diagnostics to zero without weakening checks on definite void values.

## Regression checks

- The shared `pipeline-void` and `pipeline-void-editor` fixtures check the
  failing build, all three hovers, the diagnostic range and removal of the
  diagnostic after editing. The corrected document exercises a cascade
  and a pipeline that ends with a void call.
- The `member-diagnostics-error` fixture covers direct and optional access,
  nullable unions and dynamic ternary branches.
- In an isolated VS Code profile, switching Go → TypeScript → Go in a
  copy of Pixi produced one error at 35:14 every time. Reverting the edit
  cleared it. Changing the extension to return `this` in a separate copy
  made both CLIs accept the pipeline and emit identical JavaScript.
- The same test over stdio kept the importing document unchanged and
  edited only the open `utils.vx` buffer. Both servers changed the topic
  from `void` to `Container` and back, clearing and restoring MYL2004.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0 and Go 1.27.5.
