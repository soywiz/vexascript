// VEXA_GO=dist/vexa-go node --import tsx --import ./scripts/registerTextModuleLoader.cjs validation/libraryEdits.ts
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Diagnostic, Hover, MessageConnection } from "vscode-languageserver/node.js";
import { sourceWithCursor } from "../vexa-ts/compiler/test/sourceWithCursor";
import { withServer } from "./differential/editor";

const cases = {
  "pixi/html.vx": ["app.^^^stage", "app.renderer.^^^resize", "app.^^^canvas", "app.^^^init"],
  "zod/schemas.vx": ["z.string().^^^trim", "UserSchema.^^^pick"],
  "drizzle/main.vx": ["users.name.^^^name", "adultAda?.^^^getSQL"],
  "react/html.vx": ["React.^^^useState<number>(demo()", "ReactDOM.^^^render"],
  "preact/src/App.vx": ["titleRef.^^^current"],
  "threejs/html.vx": ["renderer.^^^domElement", "renderer.^^^render(scene, camera)\nsetInterval"],
  "hono/main.vx": ["context.req.^^^param", "app.^^^request"],
  "kysely/main.vx": [".^^^selectFrom", "query.^^^sql"],
  "effect/main.vx": ["Effect.^^^runPromise"],
  "trpc/main.vx": ["appRouter.^^^createCaller", "caller.^^^greeting"],
  "tanstack-table/main.vx": ["helper.^^^accessor((row) => row.score", "table.^^^getRowModel", "row.original.^^^name"],
  "rxjs/main.vx": [".^^^pipe"]
};

export function memberEdit(source: string, marker: string) {
  const member = /\^\^\^(\w+)/.exec(marker)?.[1];
  assert.ok(member, `Missing member in ${marker}`);
  const anchor = marker.replace("^^^", "");
  const offset = source.indexOf(anchor);
  assert.ok(offset !== -1, `Anchor not found: ${marker}`);
  assert.equal(offset, source.lastIndexOf(anchor), `Anchor is ambiguous: ${marker}`);
  const { line, character } = sourceWithCursor(source.replace(anchor, () => marker));
  const start = { line, character };
  const replace = (old: string, text: string) => ({
    text, range: { start, end: { line, character: character + old.length } }
  });
  const typo = member + "Typo";
  return { change: replace(member, typo), undo: replace(typo, member) };
}

export function hasMemberError(diagnostics: Diagnostic[], { change, undo }: ReturnType<typeof memberEdit>) {
  return diagnostics.some(d => d.severity === 1 && d.code === "MYL2004" &&
    d.message.startsWith(`Property '${change.text}' does not exist on type '`) &&
    isDeepStrictEqual(d.range, undo.range));
}

async function checkFile(rpc: MessageConnection, path: string, markers: string[], label: string) {
  const source = await readFile(path, "utf8");
  const textDocument = { uri: pathToFileURL(path).href };
  let version = 1;
  const diagnostics = async () => {
    const report = await rpc.sendRequest<{ items: Diagnostic[] }>("textDocument/diagnostic", { textDocument });
    return report.items.filter(d => d.severity === 1);
  };
  const change = async (edit: ReturnType<typeof memberEdit>["change"]) => {
    await rpc.sendNotification("textDocument/didChange", {
      textDocument: { ...textDocument, version: ++version }, contentChanges: [edit]
    });
    return diagnostics();
  };
  await rpc.sendNotification("textDocument/didOpen", {
    textDocument: { ...textDocument, version, languageId: "vexa", text: source }
  });
  const baseline = await diagnostics();
  let failed = 0;
  for (const marker of markers) {
    const edit = memberEdit(source, marker);
    const hover = () => rpc.sendRequest<Hover | null>("textDocument/hover", {
      textDocument, position: edit.change.range.start
    });
    const before = await hover();
    const errors = await change(edit.change);
    const restored = await change(edit.undo);
    const after = await hover();
    const failures: string[] = [];
    if (baseline.length) failures.push(`initial error: ${baseline[0]?.message}`);
    if (!before?.contents) failures.push("missing hover");
    if (!hasMemberError(errors, edit)) {
      failures.push(`expected MYL2004 on ${edit.change.text}, got ${JSON.stringify(errors).slice(0, 400)}`);
    }
    if (restored.length) failures.push(`error after undo: ${restored[0]?.message}`);
    if (!isDeepStrictEqual(before, after)) failures.push("hover changed after undo");
    if (failures.length) {
      failed++;
      console.error(`${label} ${marker} — ${failures.join(", ")}`);
    }
  }
  await rpc.sendNotification("textDocument/didClose", { textDocument });
  console.log(`${label} ${markers.length - failed}/${markers.length} passed`);
  return failed;
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), "vexa-library-edits-"));
  try {
    for (const file of Object.keys(cases)) {
      const sample = file.split("/")[0]!;
      const from = resolve("samples", sample);
      const to = join(root, sample);
      await cp(from, to, { recursive: true, filter: path => !["node_modules", "dist", "build"].includes(basename(path)) });
      await symlink(join(from, "node_modules"), join(to, "node_modules"), "junction");
    }
    let failed = 0;
    const servers = { ts: process.env["VEXA_TS"] ?? "dist/vexa.js", go: process.env["VEXA_GO"] ?? "dist/vexa-go" };
    for (const [name, executable] of Object.entries(servers)) {
      await withServer(executable, root, async rpc => {
        for (const [file, markers] of Object.entries(cases)) {
          failed += await checkFile(rpc, join(root, file), markers, `${name} ${file}`);
        }
      }, 120_000);
    }
    if (failed) throw new Error(`${failed} library edit checks failed`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
