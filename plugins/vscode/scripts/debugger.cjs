// Launched by validation/debugger.test.ts in a disposable extension host.
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { readdir, writeFile } = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");

async function setBreakpoint(doc, line) {
  const point = new vscode.Position(line, 0);
  await vscode.window.showTextDocument(doc, { selection: new vscode.Range(point, point) });
  // F9 can finish before the workbench sends its breakpoint change to this host.
  const events = new EventEmitter();
  const listener = vscode.debug.onDidChangeBreakpoints(({ added }) => {
    if (added.some(bp => bp.location?.uri.fsPath === doc.uri.fsPath &&
        bp.location.range.start.line === line)) events.emit("added");
  });
  try {
    await Promise.all([
      once(events, "added", { signal: AbortSignal.timeout(10000) }),
      vscode.commands.executeCommand("editor.debug.action.toggleBreakpoint")
    ]);
  } catch (error) {
    throw new Error(`F9 did not set a breakpoint in ${doc.uri.fsPath}:${line + 1}`, { cause: error });
  } finally {
    listener.dispose();
  }
}

exports.run = async function run() {
  const folder = vscode.workspace.workspaceFolders[0];
  const root = folder.uri.fsPath;
  assert.equal(root, process.env.VEXA_DEBUG_WORKSPACE);
  const main = await vscode.workspace.openTextDocument(path.join(root, "main.vx"));
  const math = await vscode.workspace.openTextDocument(path.join(root, "lib/math.vx"));
  await vscode.window.showTextDocument(main);
  const api = await vscode.extensions.getExtension("soywiz.vexascript-vscodeext").activate();
  assert.equal(api.backend, process.env.VEXA_EXPECT_BACKEND);
  const lineOf = (doc, text) => {
    const offset = doc.getText().indexOf(text);
    assert.ok(offset >= 0, text);
    return doc.positionAt(offset).line;
  };
  await setBreakpoint(math, lineOf(math, "return result"));
  await setBreakpoint(main, lineOf(main, "twice(base)"));

  const events = new EventEmitter();
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory("*", {
    createDebugAdapterTracker(session) {
      return {
        onDidSendMessage(message) {
          if (message.type === "event") events.emit(message.event, session, message.body);
        }
      };
    }
  });
  const stops = [];
  async function stop(action, doc, marker, locals) {
    const [[session, event]] = await Promise.all([
      once(events, "stopped", { signal: AbortSignal.timeout(20000) }), action()
    ]);
    const threadId = event.threadId;
    const { stackFrames } = await session.customRequest("stackTrace", { threadId });
    const frame = stackFrames[0];
    stops.push([event.reason, frame.name, frame.source?.name, frame.line]);
    assert.equal(frame.source?.path, doc.uri.fsPath, JSON.stringify(stops));
    assert.equal(frame.line, lineOf(doc, marker) + 1, JSON.stringify(stops));
    if (doc === math) {
      assert.equal(stackFrames[1].source?.path, main.uri.fsPath);
      assert.equal(stackFrames[1].line, lineOf(main, "twice(base)") + 1);
    }
    const { scopes } = await session.customRequest("scopes", { frameId: frame.id });
    const local = scopes.find(scope => scope.presentationHint === "locals" || scope.name === "Local");
    assert.ok(local, JSON.stringify(scopes));
    const { variables } = await session.customRequest("variables", { variablesReference: local.variablesReference });
    for (const [name, value] of Object.entries(locals)) {
      assert.equal(variables.find(variable => variable.name === name)?.value, value, name);
    }
    return command => session.customRequest(command, { threadId });
  }

  try {
    const launch = () => vscode.debug.startDebugging(folder, "Debug VexaScript");
    const step = await stop(launch, main, "twice(base)", { seed: "21", base: "21" });
    await stop(() => step("stepIn"), math, "val result", { value: "21" });
    await stop(() => step("next"), math, "if (result", { result: "42" });
    await stop(() => step("continue"), math, "return result", { result: "42" });
    await stop(() => step("stepOut"), main, "console.log", { answer: "42" });
    await stop(() => step("next"), main, "return answer", { answer: "42" });
    await Promise.all([
      once(events, "terminated", { signal: AbortSignal.timeout(15000) }), step("continue")
    ]);
    assert.deepEqual(stops.map(stop => stop[0]), ["breakpoint", "step", "step", "breakpoint", "step", "step"]);
    assert.ok((await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", main.uri))?.length);
    const profiles = await testExplorer(root, api.explorer, stop, lineOf);
    await writeFile(process.env.VEXA_EDITOR_REPORT, JSON.stringify({ backend: api.backend, stops, profiles }));
  } finally {
    tracker.dispose();
    await vscode.debug.stopDebugging();
  }
};

async function testExplorer(root, { controller, profiles }, stop, lineOf) {
  const file = path.join(root, "sum.test.vx");
  await writeFile(file, 'test("sum") {\n  val total = 20 + 22\n\n  assert(total == 42)\n}\n');
  await writeFile(path.join(root, "broken.test.vx"), 'test("broken") { assert(false) }\n');
  const doc = await vscode.workspace.openTextDocument(file);
  await vscode.window.showTextDocument(doc);
  await controller.resolveHandler();
  assert.equal(controller.items.size, 2);
  const item = controller.items.get(doc.uri.toString());
  const broken = controller.items.get(vscode.Uri.file(path.join(root, "broken.test.vx")).toString());
  const kind = vscode.TestRunProfileKind;
  const statuses = [];
  const coverage = [];
  const create = controller.createTestRun.bind(controller);
  controller.createTestRun = (...args) => {
    const run = create(...args);
    for (const name of ["passed", "failed", "skipped", "addCoverage"]) {
      const original = run[name].bind(run);
      run[name] = (...values) => {
        if (name === "addCoverage") coverage.push([run, values[0]]);
        else statuses.push([name, values[0].label]);
        return original(...values);
      };
    }
    return run;
  };
  const cancel = new vscode.CancellationTokenSource();
  const run = (mode, files) => {
    const profile = profiles.find(p => p.kind === mode);
    const request = new vscode.TestRunRequest(files, undefined, profile);
    // VS Code reserves tests.runTests for the proposed testObserver API.
    return profile.runHandler(request, cancel.token);
  };
  await run(kind.Run, [item, broken]);
  assert.deepEqual(statuses, [["passed", "sum.test.vx"], ["failed", "broken.test.vx"]]);
  await run(kind.Coverage, [item]);
  assert.equal(coverage.length, 1, JSON.stringify(statuses));
  const [testRun, coveredFile] = coverage[0];
  assert.equal(coveredFile.uri.fsPath, file);
  const profile = profiles.find(p => p.kind === kind.Coverage);
  const details = await profile.loadDetailedCoverage(testRun, coveredFile, cancel.token);
  assert.ok(details.some(s => s.location.line === lineOf(doc, "assert(") && s.executed > 0),
    JSON.stringify(details));
  await setBreakpoint(doc, lineOf(doc, "assert("));
  let running;
  const resume = await stop(() => { running = run(kind.Debug, [item]); }, doc, "assert(", { total: "42" });
  await resume("continue");
  await running;
  await run(kind.Debug, [broken]);
  cancel.dispose();
  assert.deepEqual(statuses.slice(2), [["passed", "sum.test.vx"], ["passed", "sum.test.vx"], ["failed", "broken.test.vx"]]);
  assert.equal((await readdir(root)).some(name => name.includes(".vexa-test-")), false);
  assert.deepEqual(vscode.languages.getDiagnostics(doc.uri).map(d => d.message), []);
  return statuses;
}
