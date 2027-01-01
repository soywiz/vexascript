import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createMessageConnection, StreamMessageReader, StreamMessageWriter,
  type Diagnostic, type Hover, type Location, type MessageConnection
} from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { mismatch } from "./reduce";

/** Drive the same stdio endpoints as the extension, including startup and shutdown. */
export async function withServer<T>(
  executable: string, cwd: string, callback: (rpc: MessageConnection) => Promise<T>, timeoutMs = 30_000
): Promise<T> {
  const command = /\.m?js$/.test(executable) ? process.execPath : resolve(executable);
  const args = ["lsp", "--stdio"];
  if (command === process.execPath) args.unshift(resolve(executable));
  const child = spawn(command, args, { cwd });
  const closed = new Promise<number | null>(done => child.once("close", done));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const rpc = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  let timer: NodeJS.Timeout;
  const failure = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`LSP timed out after ${timeoutMs} ms`)), timeoutMs);
    child.once("error", reject);
    child.stdin.once("error", reject);
    rpc.onError(([error]) => reject(error));
  });
  rpc.onClose(() => rpc.dispose());
  rpc.onRequest(() => null);
  rpc.listen();
  async function run(): Promise<T> {
    await rpc.sendRequest("initialize", {
      rootUri: pathToFileURL(cwd).href, processId: process.pid,
      capabilities: {}, initializationOptions: { workspaceFileWatcher: true }
    });
    await rpc.sendNotification("initialized", {});
    const result = await callback(rpc);
    await rpc.sendRequest("shutdown");
    await rpc.sendNotification("exit");
    const status = await closed;
    if (status !== 0) throw new Error(`Unexpected LSP exit ${status}`);
    return result;
  }
  try {
    return await Promise.race([run(), failure]);
  } catch (error) {
    throw new Error(`${executable}: ${String(error)}\n${stderr}`);
  } finally {
    clearTimeout(timer!);
    rpc.dispose();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

type Files = Record<string, string>;

export function generateEditorProject(seed: number): Files {
  const cyclic = seed & 1;
  const id = (seed >>> 0).toString(36);
  const local = "step" + id;
  const imported = seed & 2 ? "renamed" + id : local;
  const exports = imported !== local ? `{ ${local} as ${imported} }` : seed & 8 ? "*" : `{ ${local} }`;
  const base = cyclic ? 'import { next } from "./helper"\nfun base(x: number): number => x * 2\n' : "";
  const alias = seed & 32;
  const editArgument = seed & 4;
  const generic = editArgument && (seed & 128);
  const inferred = editArgument && (seed & 64);
  const type = alias ? "Scalar" : "number";
  const operand = cyclic ? "next(x)" : "x";
  return {
    ...(cyclic ? { "helper.vx": 'import { base } from "./api"\nfun next(x: number): number => base(x) + 2\n' } : {}),
    "api.vx": base + (generic ? `fun ${local}<T${alias ? " extends number" : ""}>(x: T): T => x\n`
      : (alias ? "type Scalar = number\n" : "") +
        `fun ${local}(x: ${type})${inferred ? "" : ": number"} => ${operand} ${seed & 16 ? "-" : "+"} ${seed >>> 5}\n`),
    "bridge.vx": `export ${exports} from "./api"\n`,
    "main.vx": `import { ${imported} } from "./bridge"\nval answer = ${imported}${generic ? "<number>" : ""}(${seed >>> 0})\nconsole.log(answer)\n`
  };
}

function range(document: TextDocument, start: number, length: number) {
  return { start: document.positionAt(start), end: document.positionAt(start + length) };
}

async function snapshot(rpc: MessageConnection, document: TextDocument, offset: number, root: string) {
  const textDocument = { uri: document.uri };
  const params = { textDocument, position: document.positionAt(offset) };
  const diagnostic = await rpc.sendRequest<{ items: Diagnostic[] }>("textDocument/diagnostic", { textDocument });
  const hover = await rpc.sendRequest<Hover>("textDocument/hover", params);
  const signature = await rpc.sendRequest("textDocument/signatureHelp", {
    textDocument, position: document.positionAt(document.getText().indexOf("(", offset) + 1)
  });
  const definition = await rpc.sendRequest<Location | null>("textDocument/definition", params);
  const references = await rpc.sendRequest<Location[] | null>("textDocument/references", {
    ...params, context: { includeDeclaration: true }
  });
  const hints = await rpc.sendRequest("textDocument/inlayHint", {
    textDocument, range: range(document, 0, document.getText().length)
  });
  const local = await rpc.sendRequest<Hover>("textDocument/hover", {
    textDocument, position: document.positionAt(document.getText().indexOf("answer ="))
  });
  const relative = (location: Location) => ({ ...location, uri: location.uri.replace(root + "/", "") });
  // Exclude session-specific resultId and the absolute path of the temporary project.
  return {
    diagnostics: diagnostic.items, hover, local, hints, signature,
    definition: definition && relative(definition), references: references?.map(relative) ?? []
  };
}

export async function checkEditorCase(seed: number, goBinary: string, files = generateEditorProject(seed)) {
  if (Object.keys(files).some(name => !/^[\w-]+\.vx$/.test(name))) throw new Error("Invalid editor project filename");
  const differences: string[] = [];
  let requests = 0;
  const main = files["main.vx"], api = files["api.vx"];
  const editArgument = !!(seed & 4);
  const invocation = main?.match(/(?<=val answer = )\w+(?:<number>)?(?=\(\d+\))/);
  const file = editArgument ? "main.vx" : "api.vx";
  const source = files[file];
  const target = source?.match(editArgument ? /(?<=val answer = \w+(?:<number>)?\()\d+/ : /(?<=fun step\w+\(x: \w+\): )number => .*/);
  // A minimized input may have removed the call site or the edit itself.
  if (!main || !api || !source || !target || target.index === undefined || invocation?.index === undefined) {
    return { files, requests, differences };
  }
  const offset = invocation.index;
  const start = target.index, original = target[0];
  const replacement = editArgument ? '"bad"' : 'string => "ok"';
  const edited = { ...files, [file]: source.slice(0, start) + replacement + source.slice(start + target[0].length) };
  async function session(executable: string, fresh: boolean) {
    const initial = fresh ? edited : files;
    const cwd = await realpath(await mkdtemp(join(tmpdir(), "vexa-editor-")));
    const uri = (name: string) => pathToFileURL(join(cwd, name)).href;
    try {
      await Promise.all(Object.entries(initial).map(([name, text]) => writeFile(join(cwd, name), text)));
      return await withServer(executable, cwd, async rpc => {
        for (const name of ["main.vx", "api.vx"]) {
          await rpc.sendNotification("textDocument/didOpen", {
            textDocument: { uri: uri(name), languageId: "vexa", version: 1, text: initial[name] }
          });
        }
        const states = [];
        let previous = initial;
        for (const current of fresh ? [edited] : [files, edited, files]) {
          const version = states.length + 1;
          if (version > 1) {
            const before = TextDocument.create(uri(file), "vexa", version - 1, previous[file]!);
            const remove = version === 2 ? original : replacement;
            const text = version === 2 ? replacement : original;
            await rpc.sendNotification("textDocument/didChange", {
              textDocument: { uri: uri(file), version }, contentChanges: [{ range: range(before, start, remove.length), text }]
            });
          }
          const consumer = TextDocument.create(uri("main.vx"), "vexa", version, current["main.vx"]!);
          const state = await snapshot(rpc, consumer, offset, pathToFileURL(cwd).href);
          requests += 7;
          states.push(state);
          previous = current;
        }
        return states;
      });
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  }

  type State = Awaited<ReturnType<typeof snapshot>>;
  function compare(label: string, a: State, b: State) {
    for (const key of Object.keys(a) as (keyof State)[]) {
      const diff = mismatch(a[key], b[key], key);
      if (diff) differences.push(`${label}.${diff}`);
    }
  }

  const sessions = await Promise.all([process.env["VEXA_TS"] ?? "dist/vexa.js", goBinary].map(async (binary, i) => {
    const backend = i ? "go" : "ts";
    const [states, clean] = await Promise.all([session(binary, false), session(binary, true)]);
    compare(backend + ".fresh", states[1]!, clean[0]!);
    compare(backend + ".undo", states[0]!, states[2]!);
    for (const [index, state] of states.entries()) {
      const changed = index === 1;
      const label = backend + "." + (["initial", "edited", "undo"][index]);
      const type = changed && !editArgument ? "string" : "number";
      if (!JSON.stringify(state.local)?.includes("answer: " + type)) differences.push(label + ".resultType");
      if (!state.hover || !state.signature || !Array.isArray(state.hints) || !state.hints.length) {
        differences.push(label + ".missingMetadata");
      }
      if (state.definition?.uri !== "api.vx" || !state.references.some(r => r.uri === "main.vx")) {
        differences.push(label + ".navigation");
      }
      const errors = state.diagnostics.filter(d => d.severity === 1);
      if (changed && editArgument ? !errors.some(d => d.code === "MYL2008") : errors.length) {
        differences.push(label + ".argumentCheck");
      }
    }
    return states;
  }));
  sessions[0]!.forEach((state, index) => compare(["initial", "edited", "undo"][index]!, state, sessions[1]![index]!));
  return { files, differences: differences.sort(), requests };
}
