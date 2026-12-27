# Checking recovered member completions against both executables

On 32038ed2, request 51 in the shared typed completion transcript failed
only on TypeScript. The first declaration of `clock` was static. The public
instance filter rejected the name even though the same class declared a
public instance property. Search the instance hierarchy first, then use
the original lookup to reject genuinely static-only names. Keep the
required `alias` field that accepts undefined under exact optional
property types. Formatting the Go import list was the only change needed
to the recovered Go sources for this test.

## Local validation

On macOS arm64, use the Node 22 and pnpm 10 versions from CI. pnpm 11
changed the spelling of an error in a CLI transcript. Use a canonical
temporary directory (`TMPDIR=/private/tmp` here). The install-dependency
fixture tests refusal to install in the workspace parent. Both servers
reported that parent correctly, while the transcript hardcoded Linux's
`/tmp`. Substitute the actual temporary directory in the expected
response and continue comparing the complete message. The three HTTP
tests for each backend need permission to listen on loopback.

With Node 22.22.0, pnpm 10.28.2 and Go 1.24.0, build the Go CLI outside
`dist` because `pnpm cli` rebuilds that directory. Set `VEXA_GO` to the
absolute path of that binary. The six affected shared fixtures passed on
both backends, as did `go test ./...`, `pnpm cli vexa testFixtures/sample.vx`
and all 5,589 tests in `pnpm test` with Go enabled.

## Real projects

Use fresh processes for the bundled VS Code server and the native Go
`lsp --stdio` command, initialize the repository root, open the real file,
then request completion immediately after the dot and before the given
member. Compare the **ordered full items** and request diagnostics on the
same document. These checks reproduced 556 equal suggestions across the
original eight entry points.

| Source in samples | Cursor | Items |
| --- | --- | ---: |
| effect/main.vx | Effect.succeed | 334 |
| zod/main.vx | PublicUserSchema.parse | 63 |
| hono/main.vx | context.req.param | 23 |
| hono/server.vx | it.req.param | 23 |
| drizzle/main.vx | users.name in eq | 9 |
| kysely/main.vx | database.selectFrom | 30 |
| pixi/html.vx | app.renderer.resize | 55 |
| threejs/html.vx | cube.rotation.set | 19 |

The next dot still matters. For Pixi the renderer's renderPipes, sprite
and blendMode yielded 18, 5 and 8 matching suggestions. Drizzle's
`users.id` produced 24 items on both servers with eight differing details.
The two empty lists for `users.$inferSelect` and `users.$inferInsert`
also disagree with TypeScript 5.9.3, which exposes three fields on each.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
