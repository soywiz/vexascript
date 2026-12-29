# Shared methods and receiver overloads

## Two failures in the same Pixi file

The extension checks for `addTo` and `roundRect` passed. A wider stdio
probe of the same file exposed two independent differences.

- Both definitions of `app.renderer.resize` led to `AbstractRenderer.d.ts`,
  but Go showed only `function` and returned no parameter help. The union
  projection retained the source location and lost the method. The
  TypeScript server could also repeat the same signature once per branch.
- For `fill(0xff6b35)`, Go bound the last declaration on Graphics, a
  deprecated overload taking a color and an optional alpha. TypeScript
  chose the correct location for that call but displayed both functions
  as one variable in hover. Adding a second call with two arguments
  exposed the opposite navigation problem. TypeScript always jumped to
  the first declaration.

## Regression and repair

The shared `lsp-receiver-calls` transcript uses two calls on the same
implicit receiver. It checks which definition and hover belong to each
call, that both choices remain available in parameter help, and that
the active index changes even with the cursor on the first argument.
Use the checker's chosen overload for these questions. Go now uses the
same declaring class and argument matcher as explicit calls, and stores
the selected binding on the use so the next call can choose independently.

Two subclasses in the fixture inherit a common method from different
specializations of the same base. Retaining the first method unconditionally
would expose the wrong type for methods using a class argument. Go checks
declaration identity and the referenced arguments before retaining it.
The analysis test covers a return type and a nested parameter type.
TypeScript collapses identical signature labels after resolving the call.

The first protocol comparison still differed on the optional parameter
marker. TypeScript's canonical function type string omits that marker.
Render it for the selected call only, preserving generic constraints,
assertions and the checker's original type strings. The first bootstrap
also caught a local inferred as just `null` by VexaScript despite passing
`tsc`. An explicit nullable range fixed the diagnostic with the same
generated compiler bytes.

## Verification notes

Run the installed extension tests with `VEXA_SAMPLE=pixi/html` under
both backends. Both choose the current style overload of `fill` and
return a single signature for `resize`. The expanded color type still
differs in presentation. For example, Go prints the `FillInput` alias
in hover and TypeScript expands it. Compare targets and active overloads
separately from type rendering.

Rebuilding the VS Code JavaScript bundle clears the staged native
directory. A direct packaging experiment after that step produced a
JavaScript-only archive. Stage the native executables after bundling
and check the final archive against all seven build outputs. Only the
macOS arm64 binary ran on the test host.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
