const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { readFile, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { compilerCommand } = require("./server.js");

function isTestPath(relative) {
  return relative.endsWith(".test.vx") &&
    !relative.split(/[\\/]/).some(part => [".git", "dist", "node_modules"].includes(part));
}

function selectFiles(items, request) {
  const excluded = new Set((request.exclude ?? []).map(item => item.id));
  const selected = [];
  (request.include ?? items).forEach(item => {
    if (!excluded.has(item.id)) selected.push(item);
  });
  return selected;
}

function failurePosition(message, file) {
  for (const line of message.split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith(file) && !text.startsWith("at ")) continue;
    const offset = text.indexOf(file);
    if (offset < 0) continue;
    const match = /^:(\d+):(\d+)/.exec(text.slice(offset + file.length));
    if (match) return [Number(match[1]) - 1, Number(match[2]) - 1];
  }
}

// Node's LCOV reporter applies the inline source map, including the original
// workspace-relative path. Multiple files can exercise the same source line.
function mergeCoverage(totals, report, cwd) {
  let lines;
  for (const line of report.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      const file = path.resolve(cwd, line.slice(3));
      lines = undefined;
      if (file.endsWith(".vx")) {
        lines = totals.get(file) ?? new Map();
        totals.set(file, lines);
      }
    } else if (line === "end_of_record") {
      lines = undefined;
    } else if (lines && line.startsWith("DA:")) {
      const [number, hits] = line.slice(3).split(",").map(Number);
      if (number > 0 && hits >= 0) lines.set(number, (lines.get(number) ?? 0) + hits);
    }
  }
}

async function execute(command, args, cwd, token, output, env = process.env) {
  if (token.isCancellationRequested) return;
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawn(command, args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.setEncoding("utf8").on("data", output);
  child.stderr.setEncoding("utf8").on("data", output);
  const cancel = token.onCancellationRequested(() => child.kill());
  try {
    const [exitCode] = await once(child, "close");
    return exitCode;
  } finally {
    cancel.dispose();
  }
}

async function debugFile(debug, folder, program, run, token) {
  let session;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const started = debug.onDidStartDebugSession(current => {
    if (!current.configuration.program || path.relative(current.configuration.program, program)) return;
    session = current;
    if (token.isCancellationRequested) void debug.stopDebugging(session);
  });
  const stopped = debug.onDidTerminateDebugSession(current => {
    if (current.id === session?.id) finish();
  });
  const cancel = token.onCancellationRequested(() => {
    if (session) void debug.stopDebugging(session);
  });
  // js-debug sends terminated without an exit code. Keep the runner's TAP
  // summary separate from console output so failures are never reported as passes.
  const report = program + ".tap";
  try {
    const launched = await debug.startDebugging(folder, {
      name: "Debug VexaScript test", type: "node", request: "launch",
      program, outFiles: [program], sourceMaps: true, env: { NODE_TEST_CONTEXT: null },
      runtimeArgs: ["--enable-source-maps", "--test-reporter=spec", "--test-reporter-destination=stdout",
        "--test-reporter=tap", "--test-reporter-destination=" + report],
      skipFiles: ["<node_internals>/**"], outputCapture: "std"
    }, { testRun: run });
    if (!launched || !session) throw new Error("Could not start the Node debugger");
    await result;
    if (token.isCancellationRequested) return;
    const summary = await readFile(report, "utf8");
    if (!/^# fail \d+$/m.test(summary)) throw new Error("Debug session ended before tests finished.");
    if (/^# (fail|cancelled) [1-9]/m.test(summary)) throw new Error(summary);
  } finally {
    started.dispose();
    stopped.dispose();
    cancel.dispose();
    await rm(report, { force: true });
  }
}

function registerTestExplorer(vscode, context, getBackend) {
  const { workspace, tests, TestRunProfileKind: kind } = vscode;
  const controller = tests.createTestController("vexa.tests", "VexaScript");
  const pattern = "**/*.test.vx";
  const watcher = workspace.createFileSystemWatcher(pattern);
  const eligible = uri => uri.scheme === "file" && isTestPath(workspace.asRelativePath(uri, false));
  const itemFor = uri => controller.items.get(uri.toString()) ??
    controller.createTestItem(uri.toString(), workspace.asRelativePath(uri), uri);
  async function refresh() {
    const files = await workspace.findFiles(pattern, "**/{.git,dist,node_modules}/**");
    controller.items.replace(files.filter(eligible).map(itemFor));
  }
  controller.resolveHandler = item => item ? undefined : refresh();
  controller.refreshHandler = refresh;
  context.subscriptions.push(controller, watcher,
    watcher.onDidCreate(uri => { if (eligible(uri)) controller.items.add(itemFor(uri)); }),
    watcher.onDidDelete(uri => controller.items.delete(uri.toString())),
    workspace.onDidChangeWorkspaceFolders(refresh));

  async function runFile(item, mode, run, token, totals) {
    if (!workspace.isTrusted) throw new Error("Trust the workspace before running tests.");
    const folder = workspace.getWorkspaceFolder(item.uri);
    if (!folder || !eligible(item.uri)) throw new Error("Select a local VexaScript test in this workspace.");
    if (workspace.textDocuments.some(doc => doc.uri.toString() === item.id && doc.isDirty)) {
      throw new Error("Save the test file before running it.");
    }
    const cwd = folder.uri.fsPath;
    const file = item.uri.fsPath;
    // Keep relative imports and package resolution anchored to the test folder.
    const program = file + ".vexa-test-" + randomUUID() + ".mjs";
    const coverage = program + ".info";
    let tail = "";
    const output = chunk => {
      tail = (tail + chunk).slice(-8192);
      run.appendOutput(chunk.replace(/\r?\n/g, "\r\n"), undefined, item);
    };
    const cli = compilerCommand(context.extensionPath, getBackend());
    await writeFile(program, "", { flag: "wx" });
    try {
      const compiled = await execute(cli.command, [...cli.args, "test", "--compile-out", program, file],
        cwd, token, output, cli.env);
      if (compiled !== 0 || token.isCancellationRequested) throw new Error(tail || "Test compilation failed");
      if (mode === kind.Debug) return await debugFile(vscode.debug, folder, program, run, token);
      const args = ["--enable-source-maps"];
      if (mode === kind.Coverage) {
        args.push("--experimental-test-coverage", "--test-reporter=spec", "--test-reporter-destination=stdout",
          "--test-reporter=lcov", "--test-reporter-destination=" + coverage);
      }
      const code = await execute("node", [...args, program], cwd, token, output);
      if (mode === kind.Coverage && !token.isCancellationRequested) {
        mergeCoverage(totals, await readFile(coverage, "utf8"), cwd);
      }
      if (code !== 0) throw new Error(tail || "Test process did not exit successfully");
    } finally {
      await rm(program, { force: true });
      if (mode === kind.Coverage) await rm(coverage, { force: true });
    }
  }

  const details = new WeakMap();
  function handler(mode) {
    return async (request, token) => {
      const run = controller.createTestRun(request);
      const totals = new Map();
      try {
        if (!request.include && !controller.items.size) await refresh();
        for (const item of selectFiles(controller.items, request)) {
          if (token.isCancellationRequested) break;
          const start = Date.now();
          run.started(item);
          try {
            await runFile(item, mode, run, token, totals);
            if (token.isCancellationRequested) run.skipped(item);
            else run.passed(item, Date.now() - start);
          } catch (error) {
            if (token.isCancellationRequested) run.skipped(item);
            else {
              const message = new vscode.TestMessage(error.message);
              const position = failurePosition(error.message, item.uri.fsPath);
              if (position) message.location = new vscode.Location(item.uri, new vscode.Position(...position));
              run.failed(item, message, Date.now() - start);
            }
          }
        }
        for (const [file, hits] of totals) {
          const uri = vscode.Uri.file(file);
          if (!workspace.getWorkspaceFolder(uri)) continue;
          const statements = [...hits].map(([line, count]) =>
            new vscode.StatementCoverage(count, new vscode.Position(line - 1, 0)));
          const coverage = vscode.FileCoverage.fromDetails(uri, statements);
          details.set(coverage, statements);
          run.addCoverage(coverage);
        }
      } finally {
        run.end();
      }
    };
  }
  const profiles = [];
  function profile(name, mode) {
    const result = controller.createRunProfile(name, mode, handler(mode), true);
    profiles.push(result);
    context.subscriptions.push(result);
    return result;
  }
  profile("Run VexaScript tests", kind.Run);
  profile("Debug VexaScript tests", kind.Debug);
  if (kind.Coverage !== undefined && vscode.FileCoverage) {
    profile("Run VexaScript tests with coverage", kind.Coverage).loadDetailedCoverage =
      (_run, file) => details.get(file) ?? [];
  }
  return { controller, profiles };
}

module.exports = { registerTestExplorer, isTestPath, selectFiles, mergeCoverage, failurePosition };
