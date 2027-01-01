import { runCommand } from "../../vexa-ts/cli/io";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkTypescript } from "./oracle";
import { checkEditorCase } from "./editor";
import { generate, loadCorpus, type Trial } from "./generator";
import { compare, fingerprint, type Oracle } from "./compare";
import { minimize } from "./reduce";
import { probes } from "./probes";

function options() {
  const { values } = parseArgs({ options: {
    seed: { type: "string" }, count: { type: "string" }, jobs: { type: "string" },
    editor: { type: "string" }, out: { type: "string" }, native: { type: "string" },
    "no-reduce": { type: "boolean" }, replay: { type: "string" }
  } });
  function number(value: string | undefined, fallback: number, min = 0, max = 0xffffffff) {
    const n = value === undefined ? fallback : Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw Error("Invalid argument " + value);
    return n;
  }
  return {
    seed: number(values.seed, 0), count: number(values.count, 1000), jobs: number(values.jobs, 1, 1, 16),
    editor: number(values.editor, 0), replay: values.replay, out: values.out ?? "temp", native: values.native, reduce: !values["no-reduce"]
  };
}

interface Regressions { compiler: number[]; editor: number[] }

function signature(data: Awaited<ReturnType<typeof check>>["data"]) {
  return "message" in data ? data.message.split("\n")[0] : [fingerprint(data.ts), fingerprint(data.go)].join("/");
}

type Pair = ReturnType<typeof probes>;
async function check(pair: Pair, trial: Trial, oracle?: Oracle) {
  try {
    const data = await pair.run(trial);
    const differences = compare(trial, data.ts, data.go, oracle).concat(Object.keys(data.failures));
    return { differences, data, executions: data.executions };
  } catch (error) {
    const message = String(error);
    return { differences: [message.startsWith("Error: go.") ? "go.crash" : "ts.crash"], data: { message }, executions: 0 };
  }
}

async function main() {
  const config = options();
  const replay: Regressions | undefined = config.replay
    ? JSON.parse(await readFile(config.replay, "utf8")) : undefined;
  if (replay) {
    for (const id of [...replay.compiler, ...replay.editor]) {
      if (!Number.isSafeInteger(id) || id < 0 || id > 0xffffffff) throw Error("Invalid regression seed");
    }
    config.count = replay.compiler.length;
    config.editor = replay.editor.length;
  }
  const go = process.env["VEXA_GO"];
  if (config.editor && !go) throw Error("Set VEXA_GO to the CLI executable for editor cases");
  await mkdir(config.out, { recursive: true });
  const dir = await mkdtemp(join(config.out, "differential-"));
  console.log("Evidence", dir);
  const native = resolve(config.native ?? join(dir, "native"));
  if (!config.native) await runCommand("go", ["build", "-o", native, "./validation/differential/native"]);
  const corpus = await loadCorpus();
  const started = Date.now();
  const save = (name: string, value: unknown) => writeFile(join(dir, name + ".json"), JSON.stringify(value, null, 2) + "\n");
  const totals: Record<string, number> = {};
  const failures: Record<string, number> = {};
  function count(table: Record<string, number>, key: string, n = 1) { table[key] = (table[key] ?? 0) + n; }
  const seen = new Set<string>();
  const first = new Map<string, { trial: Trial; path: string; signature: string | undefined }>();
  const regressions: Regressions = { compiler: [], editor: [] };
  const workers = Array.from({ length: config.jobs }, () => probes(native));
  let seed = config.seed, failed = 0, editorFailed = 0, requests = 0;
  try {
    while (seen.size < config.count) {
      const trials: Trial[] = [];
      while (trials.length < 128 && seen.size < config.count) {
        const id = replay ? replay.compiler[seen.size]! : seed++;
        if (id > 0xffffffff) throw Error("Seed range exhausted");
        const trial = generate(id, corpus);
        if (seen.has(trial.source)) {
          if (replay) throw Error("Repeated regression input " + id);
          continue;
        }
        seen.add(trial.source);
        trials.push(trial);
      }
      const answers = checkTypescript(trials.flatMap(t => t.oracle ? [t.oracle] : []));
      count(totals, "official", answers.length);
      const tasks = trials.map(trial => ({ trial, oracle: trial.oracle ? answers.shift() : undefined }));
      const results = new Map<number, Awaited<ReturnType<typeof check>>>();
      let next = 0;
      await Promise.all(workers.map(async pair => {
        while (next < tasks.length) {
          const { trial, oracle } = tasks[next++]!;
          results.set(trial.seed, await check(pair, trial, oracle));
        }
      }));
      for (const { trial, oracle } of tasks) {
        const { differences, data, executions } = results.get(trial.seed)!;
        count(totals, "family." + trial.family);
        count(totals, trial.validity);
        count(totals, "executions", executions);
        if (!differences.length) continue;
        failed++;
        const keys = new Map(differences.map(path => [trial.family + "." + path.split("[")[0]!.split(/\.body\b/)[0], path]));
        let record = false;
        for (const [key, path] of keys) {
          count(failures, key);
          if (first.has(key)) continue;
          first.set(key, { trial, path, signature: signature(data) });
          record = true;
        }
        if (record) {
          regressions.compiler.push(trial.seed);
          await save("regressions", regressions);
          await save("case-" + trial.seed, { trial, oracle, differences, data });
        }
      }
      if (seen.size % 4096 === 0 || seen.size === config.count) console.log({ cases: seen.size, failed, nextSeed: seed });
    }
    if (config.reduce) {
      for (const [key, { trial, path, signature: expected }] of first) {
        // Preserve the full input for predicates tied to the generator's
        // expected value. Deleting a term would change the oracle itself.
        if (path.includes(".") && !/^(tokens|issues|ast)\b|\.crash$/.test(path)) continue;
        const source = await minimize(trial.source, async source => {
          const { expected: _expected, ...rest } = trial;
          const result = await check(workers[0]!, { ...rest, source });
          return result.differences.includes(path) && signature(result.data) === expected;
        });
        await save("minimal-" + key, { seed: trial.seed, path, source });
      }
    }
  } finally {
    for (const worker of workers) worker.close();
  }
  for (let i = 0; i < config.editor; i++) {
    const id = replay ? replay.editor[i]! : config.seed + i;
    const result = await checkEditorCase(id, go!);
    requests += result.requests;
    if (!result.differences.length) continue;
    editorFailed++;
    const path = result.differences[0]!;
    if (result.differences.some(diff => !failures["editor." + diff])) {
      regressions.editor.push(id);
      await save("regressions", regressions);
    }
    if (config.reduce && !failures["editor." + path]) {
      const files = { ...result.files };
      for (const [name, text] of Object.entries(files)) {
        files[name] = await minimize(text, async source => {
          const reduced = await checkEditorCase(id, go!, { ...files, [name]: source });
          return reduced.differences.includes(path);
        });
      }
      await save("project-minimal-" + id, { files, path });
    }
    for (const failure of result.differences) count(failures, "editor." + failure);
    await save("project-" + id, result);
  }
  const report = { config, nextSeed: seed, cases: seen.size, failed, editorFailed, requests, totals, failures, ms: Date.now() - started };
  await save("report", report);
  console.log(JSON.stringify(report, null, 2));
  if (failed || editorFailed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
