# Real package diagnostics through the two language servers

## Reproduction

Use the installed dependencies in each sample and build both executables.
From the repository root run the following commands.

```sh
pnpm build
go build -o dist/vexa-go ./vexa-go/cli
VEXA_GO=dist/vexa-go node --import tsx --import ./scripts/registerTextModuleLoader.cjs validation/libraryEdits.ts
```

The driver copies the twelve sample projects to a temporary directory, links
their installed dependencies and sends ranged edits over stdio. Each of the
24 sites must start clean, produce MYL2004 on the whole misspelled member
and return to a clean document with the original hover after undo. Both
servers passed all 24 cases. Each run uses one server per backend, so a
restart cannot hide a stale result. These checks cover diagnostics and hover
recovery. They do not measure suggestion latency or execute browser code.

## Causes and regression checks

- Pixi and Three.js demonstrated that checking only classes without
  `implements` or interface merges missed errors. Go now follows the same
  declared members and inheritance for all package classes. Unknown mixins
  and open index signatures still prevent a proof of absence. Preact refs
  and tRPC callers also needed checks on single closed record aliases.
  The shared `package-class-members` fixture and Go tests include valid
  members, nullable access and open shapes.
- A React namespace was missing in Go because a leading intersection
  operator in a declaration file caused the namespace to be discarded.
  A fallback for UMD exports alone left React hooks unresolved. Accepting
  leading intersections in declarations also restored Node overloads. An
  isolated parser overlay removed the new checked-bootstrap errors, while
  reverting namespace lookup alone did not. The ambient overload and
  re-export fixes keep these declarations visible.
- ReactDOM's UMD default import needs the public module exports. After the
  missing-member error worked, a clean React bundle exposed an unrelated
  `Container` alias from a different declaration file. TypeScript now checks
  the declaring module's aliases first, including declarations wrapped in
  an export. Recheck both the editor and `samples/react.test.ts` because
  the declaration metadata enters through different paths.
- TanStack Table exercises inference from object fields and arrays, a
  package function returning a consumer-defined type, and conditional
  intersections. Known fields can provide inference evidence even when a
  different constituent is unresolved. Diagnosing a missing member still
  requires a complete shape. Splitting `0 extends 1 & T ? true : false`
  at the ampersand loses the constraint. Selecting the branch first fixes
  the typo check without rejecting members present on enabled features.
  Both VexaScript implementations and TypeScript inferred `number` from
  `one<T>(arg: { item: T }): T` applied to `{ item: 12 }`.
- The Go extension lookup rejected a bitwise `int` as a receiver of a
  `number` extension. Sharing receiver selection with completions restored
  the widening and retained exact overload priority. Removing the old
  boxed-type comparison initially lost string-literal auto-imports, so the
  shared lookup now widens literals too. Both runtimes print
  `2 int number` in the `extension-number-receiver` fixture.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
