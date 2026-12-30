// node scripts/benchmarkReferences.cjs <native executable or vexa.mjs> [...]
// Set VEXA_RUNS to repeat, alternating order between fresh processes.
// Set VEXA_CLOSED=1 to keep the importing document closed through the burst.
// Every measurement includes JSON-RPC transport. Document analysis is fenced
// with a definition request so we can time the first search after each edit.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { readFile } = require("node:fs/promises");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require("vscode-languageserver/node.js");

async function benchmark(server) {
  const rootUri = pathToFileURL(process.cwd()).href;
  const uri = name => pathToFileURL(resolve("samples/pixi", name)).href;
  const utils = { uri: uri("utils.vx") };
  const html = { uri: uri("html.vx") };
  const source = await readFile(new URL(utils.uri), "utf8");
  const consumer = await readFile(new URL(html.uri), "utf8");
  const args = server.endsWith(".mjs") ? [process.execPath, server] : [server, "lsp"];
  const child = spawn(args[0], [...args.slice(1), "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
  const rpc = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  const results = [];
  const expected = new Map();
  const at = token => {
    const index = source.indexOf(token);
    assert.ok(index >= 0);
    const lines = source.slice(0, index).split("\n");
    return { textDocument: utils, position: { line: lines.length - 1, character: lines.at(-1).length } };
  };
  const definition = () => rpc.sendRequest("textDocument/definition", at("addTo"));
  async function search(label, token, count) {
    const start = performance.now();
    const refs = await rpc.sendRequest("textDocument/references", { ...at(token), context: { includeDeclaration: true } });
    const ms = performance.now() - start;
    const locations = refs.map(ref => [ref.uri.slice(rootUri.length + 1), ref.range.start, ref.range.end]);
    assert.equal(locations.length, count, label);
    const key = token + count;
    if (expected.has(key)) assert.deepEqual(locations, expected.get(key));
    else expected.set(key, locations);
    results.push({ label, ms, key });
  }
  rpc.listen();
  rpc.onRequest(() => null);
  const timeout = setTimeout(() => child.kill(), 120_000);
  try {
    await rpc.sendRequest("initialize", {
      rootUri, processId: process.pid,
      capabilities: {}, initializationOptions: { workspaceFileWatcher: true }
    });
    await rpc.sendNotification("initialized", {});
    const closed = process.env.VEXA_CLOSED === "1";
    const open = (doc, text) => rpc.sendNotification("textDocument/didOpen", {
      textDocument: { ...doc, version: 1, languageId: "vexa", text }
    });
    await open(utils, source);
    if (!closed) await open(html, consumer);
    await definition();
    await search("cold x", "x: number", 10);
    for (let i = 0; i < 7; i++) {
      await search("warm x", "x: number", 10);
      await search("operator+", "operator+", 3);
      await search("addTo", "addTo", 5);
    }
    await Promise.all(Array.from({ length: 4 }, () => search("burst x", "x: number", 10)));
    if (closed) await open(html, consumer);
    let version = 1;
    for (const [label, text, count] of [
      ["edited", consumer.replace("center.x, height", "0, height"), 9],
      ["removed import", "val x = 1\n", 8],
      ["restored", consumer, 10]
    ]) {
      await rpc.sendNotification("textDocument/didChange", { textDocument: { ...html, version: ++version }, contentChanges: [{ text }] });
      await definition();
      await search(label, "x: number", count);
    }
    await rpc.sendNotification("textDocument/didClose", { textDocument: html });
    await definition();
    await search("closed again", "x: number", 10);
    await rpc.sendRequest("shutdown");
    await rpc.sendNotification("exit");
    return { server, results, locations: Object.fromEntries(expected) };
  } finally {
    clearTimeout(timeout);
    rpc.dispose();
    child.kill();
  }
}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

async function compare(servers) {
  const repeats = Number(process.env.VEXA_RUNS ?? 1);
  assert.ok(Number.isInteger(repeats) && repeats > 0);
  if (!servers.length) servers.push("plugins/vscode/dist/vexa.mjs");
  const runs = [];
  for (let i = 0; i < repeats; i++) {
    for (const server of servers) {
      const run = await benchmark(server);
      if (runs.length) assert.deepEqual(run.locations, runs[0].locations, server);
      runs.push(run);
    }
    servers.reverse();
  }
  const medians = {};
  for (const server of servers) {
    const times = {};
    for (const run of runs.filter(run => run.server === server)) {
      // The burst ends when the last of the four requests finishes.
      const burst = [];
      for (const { label, ms } of run.results) {
        if (label === "burst x") burst.push(ms);
        else (times[label] ??= []).push(ms);
      }
      (times["burst x"] ??= []).push(Math.max(...burst));
    }
    medians[server] = Object.fromEntries(Object.entries(times).map(([label, values]) => [label, median(values)]));
  }
  console.log(JSON.stringify({ medians, locations: runs[0].locations, runs: runs.map(({ server, results }) => ({ server, results })) }, null, 2));
}

compare(process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
