import type { JsonRpcRequest } from "../compiler/utils/jsonrpc/message";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, assert, beforeAll, describe, it } from "../compiler/test/expect";
import { sourceWithCursor } from "../compiler/test/sourceWithCursor";
import { COMPILER_VERSION } from "../compiler/compilerVersion";
import { runtimeFixtures, runJavaScriptFixture } from "../compiler/test/runtimeFixtures";
import { buildDistribution } from "../../scripts/build";
import { runCommandCapture } from "./io";
import { stageParityFiles, type ParitySetupFile } from "./parityFiles";

interface Fixture {
  name: string;
  args: string[];
  input?: string;
  expected?: string;
  stdoutExpected?: string;
  stderrExpected?: string;
  prependPath?: string;
  exitCode?: number;
  timing?: boolean;
  setup?: ParitySetupFile[];
  files?: Record<string, string>;
  execute?: { file: string; expected: string };
  protocol?: "lsp" | "http";
  capabilities?: string[] | "all";
  observeServerEvents?: string[];
  observeTimingMessages?: string[];
  updateFilesAfterResponse?: Record<number, ParitySetupFile[]>;
  workspaceConfiguration?: {
    value: Record<string, unknown>;
    refreshRequests: string[];
  };
}

interface Command {
  executable: string;
  args: string[];
  runtimeDeclarations?: string;
}

interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface LspMessage extends JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number;
  result?: unknown;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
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

async function exchangeLsp(
  child: ChildProcessWithoutNullStreams,
  input: string,
  fixture: Fixture,
  cwd: string
): Promise<string> {
  const messages = readLspMessages(child);
  const configuration = fixture.workspaceConfiguration;
  const capabilities = fixture.capabilities ?? [];
  const observedMethods = new Set(fixture.observeServerEvents);
  const responses: string[] = [];
  const cursors = new Map<string, { line: number; character: number }>();
  function send(line: string): void {
    child.stdin.write("Content-Length: " + Buffer.byteLength(line) + "\r\n\r\n" + line);
  }
  for (const line of input.trim().split("\n")) {
    const { sourceFixture, cursorFixture, useFixtureCursor, ...request } = JSON.parse(line) as LspMessage & {
      sourceFixture?: string;
      cursorFixture?: string;
      useFixtureCursor?: boolean;
    };
    const fixtureSource = cursorFixture ?? sourceFixture;
    if (fixtureSource) {
      const params = request.params as { textDocument: { uri: string; text?: string } };
      const source = await readFile(resolve(fixtures, fixtureSource), "utf8");
      if (cursorFixture) {
        const marked = sourceWithCursor(source);
        params.textDocument.text = marked.source;
        cursors.set(params.textDocument.uri, { line: marked.line, character: marked.character });
      } else {
        params.textDocument.text = source;
      }
    }
    if (useFixtureCursor) {
      const params = request.params as { textDocument: { uri: string }; position?: { line: number; character: number } };
      const position = cursors.get(params.textDocument.uri);
      assert.ok(position, "No cursor for " + params.textDocument.uri);
      params.position = position;
    }
    send(JSON.stringify(request));
    const pending = new Set(
      request.method === "workspace/didChangeConfiguration" && configuration
        ? ["workspace/configuration", ...configuration.refreshRequests]
        : []
    );
    if (request.id === undefined && pending.size === 0) continue;
    const seenEvents = new Set<string>();
    for (;;) {
      const message = await messages.next();
      assert.ok(!message.done, "LSP exited before responding to " + request.method);
      const response = message.value;
      if (response.method) {
        if (response.method === "window/logMessage") {
          const message = (response.params as { message?: string } | undefined)?.message;
          if (message && fixture.observeTimingMessages?.some((prefix) => message.startsWith("[Timing] " + prefix))) {
            responses.push(JSON.stringify({ method: response.method, message: message.replace(/\d+(?:\.\d+)?ms/g, "@TIME@ms") }));
          }
        }
        if (observedMethods.has(response.method)) {
          const event = JSON.stringify({ method: response.method, params: response.params });
          // Request IDs belong to the sending server. A repeated refresh before
          // the same response asks the client to perform the same work.
          if (!seenEvents.has(event)) {
            responses.push(event);
            seenEvents.add(event);
          }
        }
        if (response.id !== undefined) {
          let reply: { result: unknown } | { error: { code: number; message: string } };
          if (response.method === "workspace/configuration" && configuration) {
            assert.deepEqual(response.params, { items: [{ section: "vexa" }] });
            reply = { result: [configuration.value] };
          } else if (response.method === "workspace/diagnostic/refresh" || pending.has(response.method)) {
            reply = { result: null };
          } else {
            reply = { error: { code: -32601, message: "Method not found" } };
          }
          send(JSON.stringify({ jsonrpc: "2.0", id: response.id, ...reply }));
          pending.delete(response.method);
          if (request.id === undefined && pending.size === 0) break;
        }
        continue;
      }
      if (response.id !== request.id) continue;
      assert.equal(response.jsonrpc, "2.0");
      if (request.method === "initialize") {
        const result = response.result as { serverInfo?: unknown; capabilities?: Record<string, unknown> };
        assert.equal(result.capabilities?.["documentSymbolProvider"], true);
        const selected = capabilities === "all" ? result.capabilities :
          capabilities.length === 0 ? undefined : Object.fromEntries(capabilities.map((name) => {
            assert.ok(result.capabilities && Object.prototype.hasOwnProperty.call(result.capabilities, name), "Missing LSP capability " + name);
            return [name, result.capabilities[name]];
          }));
        response.result = {
          serverInfo: result.serverInfo,
          ...(selected ? { capabilities: selected } : {})
        };
      }
      const { jsonrpc: _version, ...payload } = response;
      responses.push(JSON.stringify(payload));
      if (request.id !== undefined) {
        const updatedFiles = fixture.updateFilesAfterResponse?.[request.id];
        if (updatedFiles) await stageParityFiles(fixtures, cwd, updatedFiles);
      }
      break;
    }
  }
  child.stdin.end();
  return responses.join("\n") + "\n";
}

interface HttpRequestFixture {
  path: string;
  expected: string;
  contentType?: string;
  status?: number;
}

interface HttpFixture {
  browser?: { executable: string; output: string };
  requests: HttpRequestFixture[];
  reload?: { input: string; destination: string; requests: HttpRequestFixture[] };
}

async function exchangeHttp(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  fixture: HttpFixture,
  blockedPort?: number
): Promise<string> {
  let output = "";
  const listening = new Promise<string>((resolvePromise, reject) => {
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      const port = /Serving at http:\/\/localhost:(\d+)/.exec(output)?.[1];
      if (port) resolvePromise(port);
    });
    child.on("error", reject);
    child.on("close", () => reject(new Error("Server did not start\n" + output)));
  });
  const port = await listening;
  if (blockedPort !== undefined) {
    assert.ok(Number(port) > blockedPort, "The dev server should select a port after the occupied port");
  }
  const base = "http://127.0.0.1:" + port;
  const signal = AbortSignal.timeout(10_000);
  async function checkRequests(requests: readonly HttpRequestFixture[]): Promise<string> {
    let html = "";
    for (const request of requests) {
      const response = await fetch(base + request.path, { signal });
      assert.equal(response.status, request.status ?? 200);
      assert.equal(response.headers.get("cache-control"), "no-cache");
      if (request.contentType) assert.equal(response.headers.get("content-type"), request.contentType);
      const content = await response.text();
      assert.equal(content, await expectedText(request.expected));
      if (request.path === "/") html = content;
    }
    return html;
  }
  const html = await checkRequests(fixture.requests);
  if (fixture.browser) {
    const file = resolve(cwd, fixture.browser.output);
    let opened = "";
    while (!opened.trim()) {
      opened = await readFile(file, "utf8").catch(() => "");
      if (!opened.trim()) await delay(20, undefined, { signal });
    }
    assert.equal(opened, "http://localhost:" + port + "\n");
  }
  if (fixture.reload) {
    const eventStream = await fetch(base + "/__vexa_live_reload", { signal });
    assert.match(eventStream.headers.get("content-type") ?? "", /^text\/event-stream/);
    const reader = eventStream.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let events = "";
    try {
      async function waitFor(event: string): Promise<void> {
        while (!events.includes(event)) {
          const { done, value } = await reader!.read();
          assert.equal(done, false, "Server closed the live reload stream");
          events += decoder.decode(value, { stream: true });
        }
      }
      await waitFor("event: ready\ndata: 1\n\n");
      const source = resolve(cwd, fixture.reload.destination);
      const replacement = source + ".tmp";
      await writeFile(replacement, await expectedText(fixture.reload.input));
      await rename(replacement, source);
      await waitFor("event: reload\ndata: 2\n\n");
      assert.equal(events, await expectedText("serve-sse.expected"));
      await checkRequests(fixture.reload.requests);
    } finally {
      await reader.cancel();
    }
  }
  const timings = output.split("\n").filter((line) =>
    /^Bundled in [\d.]+ms \(parse [\d.]+ms, analysis [\d.]+ms, emit [\d.]+ms\)$/.test(line));
  assert.equal(timings.length, fixture.reload ? 2 : 1);
  return html;
}

async function execute(command: Command, fixture: Fixture, cwd: string, input: string): Promise<Output> {
  const http = fixture.protocol === "http" ? JSON.parse(input) as HttpFixture : undefined;
  if (!http || !fixture.args.includes("@BLOCKED_PORT@")) {
    return await executeFixture(command, fixture, cwd, input, http);
  }

  const blocker = createNetServer();
  await new Promise<void>((listening, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", () => {
      blocker.off("error", reject);
      listening();
    });
  });
  try {
    const address = blocker.address();
    assert.ok(address && typeof address !== "string");
    return await executeFixture(command, fixture, cwd, input, http, address.port);
  } finally {
    await new Promise<void>((closed, reject) => {
      blocker.close((error) => error ? reject(error) : closed());
    });
  }
}

async function executeFixture(
  command: Command,
  fixture: Fixture,
  cwd: string,
  input: string,
  http?: HttpFixture,
  blockedPort?: number
): Promise<Output> {
  const env: NodeJS.ProcessEnv = { ...process.env, TSX_TSCONFIG_PATH: resolve(root, "tsconfig.json") };
  if (fixture.prependPath) {
    env["PATH"] = [resolve(cwd, fixture.prependPath), env["PATH"]].filter(Boolean).join(delimiter);
  }
  if (http?.browser) env["BROWSER"] = resolve(cwd, http.browser.executable);
  const args = blockedPort === undefined
    ? fixture.args
    : fixture.args.map((argument) => argument === "@BLOCKED_PORT@" ? String(blockedPort) : argument);
  const child = spawn(command.executable, [...command.args, ...args], {
    cwd,
    env,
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
      stdout = await exchangeLsp(child, input, fixture, cwd);
      child.stdout.resume();
    } else if (http) {
      child.stdin.end();
      stdout = await exchangeHttp(child, cwd, http, blockedPort);
      child.kill();
      await exit;
      return { code: 0, stdout, stderr };
    } else {
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      if (input.length > 0) child.stdin.end(input);
      else child.stdin.end();
    }
    const code = await exit;
    return { code, stdout, stderr };
  } catch (error) {
    child.kill();
    await exit.catch(() => undefined);
    throw error;
  }
}

async function expectedText(path: string, runtimeDeclarations = resolve(root, "vexa-ts", "compiler", "runtime")): Promise<string> {
  return (await readFile(resolve(fixtures, path), "utf8"))
    .replace(/@VERSION@/g, COMPILER_VERSION)
    .replace(/@TMPDIR@/g, await realpath(tmpdir()))
    .replace(/@RUNTIME_URI@/g, pathToFileURL(runtimeDeclarations).href);
}

async function checkFixture(command: Command, fixture: Fixture): Promise<void> {
  // Use the physical path seen by both child processes, including on macOS
  // where /var is a symlink to /private/var.
  const cwd = fixture.setup ? await realpath(await mkdtemp(join(tmpdir(), "vexa-parity-"))) : fixtures;
  try {
    await stageParityFiles(fixtures, cwd, fixture.setup ?? []);
    const input = fixture.input ? (await readFile(resolve(fixtures, fixture.input), "utf8"))
      .replace(/@ROOT_URI@/g, pathToFileURL(cwd).href) : "";
    const expected = await expectedText(fixture.expected ?? (fixture.name + ".expected"), command.runtimeDeclarations);
    const result = await execute(command, fixture, cwd, input);
    const exitCode = fixture.exitCode ?? 0;
    const stdout = result.stdout.split(cwd).join("@WORK@");
    assert.equal(result.code, exitCode, result.stderr);
    if (fixture.protocol === "lsp") {
      // Object key order is immaterial to JSON-RPC clients.
      assert.deepEqual(stdout.trim().split("\n").map((line) => JSON.parse(line)),
        expected.trim().split("\n").map((line) => JSON.parse(line)));
    } else {
      const stableOutput = fixture.timing ? stdout.replace(/\b\d+(?:\.\d+)?ms\b/g, "@TIME@ms") : stdout;
      const expectedOutput = fixture.stdoutExpected ? await expectedText(fixture.stdoutExpected) : exitCode === 0 ? expected : "";
      if (exitCode === 0 && fixture.args[0] === "ast" && expectedOutput.startsWith("{")) {
        assert.deepEqual(JSON.parse(stableOutput), JSON.parse(expectedOutput));
      } else {
        assert.equal(stableOutput, expectedOutput);
      }
    }
    const expectedError = fixture.stderrExpected ? await expectedText(fixture.stderrExpected) : exitCode === 0 ? "" : expected;
    assert.equal(result.stderr.split(cwd).join("@WORK@"), expectedError);
    for (const [file, expectedFile] of Object.entries(fixture.files ?? {})) {
      assert.equal(await readFile(resolve(cwd, file), "utf8"), await expectedText(expectedFile));
    }
    if (fixture.execute) {
      const executed = await runCommandCapture(process.execPath, [resolve(cwd, fixture.execute.file)], { cwd });
      assert.equal(executed.code, 0, executed.stderr);
      assert.equal(executed.stdout, await expectedText(fixture.execute.expected));
      assert.equal(executed.stderr, "");
    }
  } finally {
    if (fixture.setup) await rm(cwd, { force: true, recursive: true });
  }
}

async function checkBundleSourceMaps(cli: Command, native: Command, fixture: Fixture, file: string, golden: string) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "vexa-bundle-map-")));
  const mapped = { ...fixture, args: [...fixture.args, "--source-map"] };
  const output = resolve(cwd, file);
  try {
    await stageParityFiles(fixtures, cwd, fixture.setup ?? []);
    const expected = await expectedText(golden);
    async function build(command: Command) {
      const result = await execute(command, mapped, cwd, "");
      assert.equal(result.code, 0, result.stderr);
      const js = await readFile(output, "utf8");
      assert.equal(js, expected + "\n//# sourceMappingURL=" + basename(file) + ".map");
      const sourceMap = await readFile(output + ".map", "utf8");
      const map = JSON.parse(sourceMap) as { sources: string[]; sourcesContent: string[] };
      const inputs = await Promise.all(map.sources.map(path => readFile(resolve(dirname(output), path), "utf8")));
      assert.deepEqual(map.sourcesContent, inputs);
      return { result, sourceMap };
    }
    const first = await build(cli);
    await rm(output);
    await rm(output + ".map");
    assert.deepEqual(await build(native), first);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

async function checkStarter(command: Command) {
  const cwd = await mkdtemp(join(tmpdir(), "vexa-starter-"));
  const run = (...args: string[]) => runCommandCapture(command.executable, [...command.args, ...args], { cwd });
  try {
    // A collision on the last file must leave the entire directory unchanged.
    for (const kind of ["file", "directory", ...(process.platform === "win32" ? [] : ["symlink"])]) {
      const path = join(cwd, kind, "vexascript.json");
      await mkdir(join(cwd, kind));
      if (kind === "file") await writeFile(path, "preserve");
      else if (kind === "directory") await mkdir(path);
      else await symlink("missing.json", path);
      const result = await run("init", kind);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /'vexascript.json' already exists/);
      assert.deepEqual(await readdir(join(cwd, kind)), ["vexascript.json"]);
      if (kind === "file") assert.equal(await readFile(path, "utf8"), "preserve");
    }
    const starter = await run("init");
    assert.equal(starter.code, 0, starter.stderr);
    const built = await run("build");
    assert.equal(built.code, 0, built.stderr);
    const result = await run("run", "main.vx");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "Hello, VexaScript!\n");
    const tests = await run("test", "main.test.vx");
    assert.equal(tests.code, 0, tests.stderr);
    assert.match(tests.stdout, /1 test file passed/);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

describe("shared CLI fixtures", async () => {
  const cases = JSON.parse(await readFile(resolve(fixtures, "cases.json"), "utf8")) as Fixture[];
  // A filtered-out suite never runs its teardown. Only build when a case runs.
  let distribution: string | undefined;
  let cli: Command;
  beforeAll(async () => {
    distribution = await mkdtemp(join(root, ".vexa-parity-cli-"));
    await buildDistribution({
      entryPoint: resolve(root, "vexa-ts", "cli", "cli-bin.ts"),
      viteEntryPoint: resolve(root, "vexa-ts", "cli", "vitePlugin.ts"),
      viteTypesPath: resolve(root, "vexa-ts", "cli", "vitePlugin.public.d.ts"),
      outputDir: distribution,
      runtimeDir: resolve(root, "vexa-ts", "compiler", "runtime"),
    });
    cli = { executable: process.execPath, args: [join(distribution, "vexa.js")], runtimeDeclarations: distribution };
  });
  afterAll(async () => {
    if (distribution) await rm(distribution, { recursive: true, force: true });
  });

  for (const fixture of cases) it("TypeScript " + fixture.name, () => checkFixture(cli, fixture));
  it("TypeScript init protects existing files and creates a runnable project", () => checkStarter(cli));
  const binary = process.env["VEXA_GO"];
  const checkMaps = process.env["VEXA_DEBUG_BUNDLE_PARITY"] === "1";
  if (checkMaps && !binary) throw new Error("VEXA_DEBUG_BUNDLE_PARITY requires VEXA_GO");
  if (binary) {
    const native = { executable: resolve(binary), args: [] };
    for (const fixture of cases) it("Go " + fixture.name, () => checkFixture(native, fixture));
    it("Go init protects existing files and creates a runnable project", () => checkStarter(native));
    if (checkMaps) {
      for (const fixture of cases) {
        const [command, input] = fixture.args;
        if (command !== "bundle" || !input?.endsWith(".vx") || !fixture.setup || fixture.exitCode ||
            fixture.args.includes("--source-map")) continue;
        for (const [file, golden] of Object.entries(fixture.files ?? {})) {
          if (!/\.m?js$/.test(file)) continue;
          it("bundle source maps " + fixture.name, () => checkBundleSourceMaps(cli, native, fixture, file, golden));
        }
      }
    }
  }
});

describe("Go runtime fixtures", async () => {
  const binary = process.env["VEXA_GO"];
  if (!binary) return;
  for (const fixture of await runtimeFixtures()) {
    if (!fixture.go) continue;
    it(fixture.title, async () => {
      const cwd = await mkdtemp(join(tmpdir(), "vexa-runtime-"));
      try {
        const input = join(cwd, fixture.slug + ".vx");
        const output = join(cwd, "fixture.js");
        await copyFile(fixture.input, input);
        for (const target of fixture.targets) {
          const result = await runCommandCapture(resolve(binary), ["build", input, "--target", target, "--out", output], { cwd });
          assert.equal(result.code, 0, result.stderr);
          const code = await readFile(output, "utf8");
          await runJavaScriptFixture(code, fixture.expected);
          if (fixture.typescript) {
            const tsInput = join(cwd, fixture.slug + ".ts");
            await copyFile(fixture.input, tsInput);
            const tsMode = await runCommandCapture(resolve(binary), ["build", tsInput, "--target", target, "--out", output, "--transpile-only"], { cwd });
            assert.equal(tsMode.code, 0, tsMode.stderr);
            assert.equal(await readFile(output, "utf8"), code);
          }
        }
      } finally {
        await rm(cwd, { force: true, recursive: true });
      }
    });
  }
});
