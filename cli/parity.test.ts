import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assert, describe, it } from "../compiler/test/expect";
import { COMPILER_VERSION } from "../compiler/compilerVersion";

interface Fixture {
  name: string;
  args: string[];
  input?: string;
  expected?: string;
  exitCode?: number;
  setup?: string[];
  files?: Record<string, string>;
  protocol?: "lsp";
}

interface Command {
  executable: string;
  args: string[];
}

interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface LspMessage {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  result?: unknown;
}

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = resolve(root, "testFixtures", "parity");

async function* readLspMessages(child: ChildProcessWithoutNullStreams): AsyncGenerator<LspMessage> {
  let pending = Buffer.alloc(0);
  for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const headerEnd = pending.indexOf("\r\n\r\n");
      if (headerEnd < 0) break;
      const length = /^Content-Length:\s*(\d+)$/im.exec(pending.subarray(0, headerEnd).toString())?.[1];
      assert.ok(length, "LSP message is missing Content-Length");
      const messageStart = headerEnd + 4;
      const messageEnd = messageStart + Number(length);
      if (messageEnd > pending.length) break;
      yield JSON.parse(pending.subarray(messageStart, messageEnd).toString()) as LspMessage;
      pending = pending.subarray(messageEnd);
    }
  }
}

async function exchangeLsp(child: ChildProcessWithoutNullStreams, input: string): Promise<string> {
  const messages = readLspMessages(child);
  const responses: string[] = [];
  function send(line: string): void {
    child.stdin.write("Content-Length: " + Buffer.byteLength(line) + "\r\n\r\n" + line);
  }
  for (const line of input.trim().split("\n")) {
    const request = JSON.parse(line) as LspMessage;
    send(line);
    if (request.id === undefined) continue;
    for (;;) {
      const message = await messages.next();
      assert.ok(!message.done, "LSP exited before responding to " + request.method);
      const response = message.value;
      if (response.method) {
        if (response.id !== undefined) {
          const result = response.method === "workspace/diagnostic/refresh"
            ? { result: null }
            : { error: { code: -32601, message: "Method not found" } };
          send(JSON.stringify({ jsonrpc: "2.0", id: response.id, ...result }));
        }
        continue;
      }
      if (response.id !== request.id) continue;
      assert.equal(response.jsonrpc, "2.0");
      if (request.method === "initialize") {
        // Check the shared server identity without suppressing differences in
        // the capability sets that each backend currently implements.
        const result = response.result as { serverInfo?: unknown; capabilities?: { documentSymbolProvider?: boolean } };
        assert.equal(result.capabilities?.documentSymbolProvider, true);
        response.result = { serverInfo: result.serverInfo };
      }
      const { jsonrpc: _version, ...payload } = response;
      responses.push(JSON.stringify(payload));
      break;
    }
  }
  child.stdin.end();
  return responses.join("\n") + "\n";
}

async function execute(command: Command, fixture: Fixture, cwd: string, input: string): Promise<Output> {
  const child = spawn(command.executable, [...command.args, ...fixture.args], {
    cwd,
    env: { ...process.env, TSX_TSCONFIG_PATH: resolve(root, "tsconfig.json") },
    signal: AbortSignal.timeout(30_000),
  });
  let stdout = "";
  let stderr = "";
  const exit = new Promise<number | null>((resolvePromise, reject) => {
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", resolvePromise);
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  try {
    if (fixture.protocol === "lsp") {
      stdout = await exchangeLsp(child, input);
      child.stdout.resume();
    } else {
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stdin.end(input);
    }
    const code = await exit;
    return { code, stdout, stderr };
  } catch (error) {
    child.kill();
    await exit.catch(() => undefined);
    throw error;
  }
}

async function expectedText(path: string): Promise<string> {
  return (await readFile(resolve(fixtures, path), "utf8")).replace(/@VERSION@/g, COMPILER_VERSION);
}

async function checkFixture(command: Command, fixture: Fixture): Promise<void> {
  const cwd = fixture.setup ? await mkdtemp(join(tmpdir(), "vexa-parity-")) : fixtures;
  try {
    await Promise.all((fixture.setup ?? []).map((file) => copyFile(resolve(fixtures, file), resolve(cwd, file))));
    const input = fixture.input ? (await readFile(resolve(fixtures, fixture.input), "utf8"))
      .replace(/@ROOT_URI@/g, pathToFileURL(cwd).href) : "";
    const expected = await expectedText(fixture.expected ?? (fixture.name + ".expected"));
    const result = await execute(command, fixture, cwd, input);
    const exitCode = fixture.exitCode ?? 0;
    const stdout = result.stdout.split(cwd).join("@WORK@");
    assert.equal(result.code, exitCode, result.stderr);
    if (fixture.protocol === "lsp") {
      // Object key order is immaterial to JSON-RPC clients.
      assert.deepEqual(stdout.trim().split("\n").map((line) => JSON.parse(line)),
        expected.trim().split("\n").map((line) => JSON.parse(line)));
    } else {
      const stableOutput = fixture.name === "build" ? stdout.replace(/\b\d+(?:\.\d+)?ms\b/g, "@TIME@ms") : stdout;
      assert.equal(stableOutput, exitCode === 0 ? expected : "");
    }
    assert.equal(result.stderr.split(cwd).join("@WORK@"), exitCode === 0 ? "" : expected);
    for (const [file, expectedFile] of Object.entries(fixture.files ?? {})) {
      assert.equal(await readFile(resolve(cwd, file), "utf8"), await expectedText(expectedFile));
    }
  } finally {
    if (fixture.setup) await rm(cwd, { force: true, recursive: true });
  }
}

describe("shared CLI fixtures", async () => {
  const cases = JSON.parse(await readFile(resolve(fixtures, "cases.json"), "utf8")) as Fixture[];
  const backends = new Map<string, Command>([
    ["TypeScript", {
      executable: process.execPath,
      args: [
        "--import", resolve(root, "node_modules", "tsx", "dist", "loader.mjs"),
        "--import", resolve(root, "scripts", "registerTextModuleLoader.cjs"),
        resolve(root, "cli", "cli-bin.ts"),
      ],
    }],
  ]);
  if (process.env["VEXA_GO"]) {
    backends.set("Go", { executable: resolve(process.env["VEXA_GO"]), args: [] });
  }

  for (const [backend, command] of backends) {
    for (const fixture of cases) {
      it(backend + " " + fixture.name, () => checkFixture(command, fixture));
    }
  }
});
