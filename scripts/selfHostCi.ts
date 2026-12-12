import { appendFile, readdir, readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runCommandCapture } from "../cli/io";
import { selfHostCompiler } from "../cli/selfHost";
import { fileExists } from "../compiler/utils/fs";

export interface SelfHostCiStage {
  name: string;
  elapsedMilliseconds: number;
  status: "passed" | "failed";
  detail: string;
}

function summaryCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

export function renderSelfHostSummary(
  stages: readonly SelfHostCiStage[],
  runner: string,
): string {
  const passed = stages.every((stage) => stage.status === "passed");
  return [
    "## VexaScript JavaScript self-hosting",
    "",
    "Status: **" + (passed ? "passed" : "failed") + "** on " + runner + ".",
    "",
    "| Stage | Wall time | Status | Result |",
    "| --- | ---: | --- | --- |",
    ...stages.map((stage) =>
      "| " + summaryCell(stage.name) + " | " + (stage.elapsedMilliseconds / 1000).toFixed(3) + " s" +
      " | " + stage.status + " | " + summaryCell(stage.detail) + " |"
    ),
    "",
    "Each generation is a fresh process. Times include process startup and output writes.",
    "Both seeds bundle the same TypeScript entrypoint with semantic checks disabled.",
    "The Go seed uses esbuild's Go API. Both series use generated VexaScript compilers for subsequent generations.",
    "Fixed-point checks require the generated VexaScript bundles to match byte for byte.",
  ].join("\n");
}

interface CompilerSeed {
  command: string;
  args?: string[];
  outputIsCanonical?: boolean;
}

interface Benchmark {
  name: string;
  times: number[];
}

async function benchmarkVexa(temporary: string, seeds: readonly { name: string; seed: CompilerSeed }[]): Promise<Benchmark[]> {
  const input = resolve("testFixtures", "parity", "program.input.vx");
  const output = join(temporary, "program.js");
  const expectations = await Promise.all(["build.js.expected", "build.map.expected"].map((file) =>
    readFile(resolve("testFixtures", "parity", file))
  ));
  const results = seeds.map(({ name }) => ({ name, times: [] as number[] }));
  for (let iteration = 0; iteration < 5; iteration += 1) {
    for (let offset = 0; offset < seeds.length; offset += 1) {
      const index = (iteration + offset) % seeds.length;
      const { name, seed } = seeds[index]!;
      const started = performance.now();
      const command = await runCommandCapture(seed.command, [
        ...(seed.args ?? []), "build", input, "--out", output,
      ]);
      const elapsed = performance.now() - started;
      if (command.code !== 0) {
        throw new Error(name + " failed to compile the benchmark fixture\n" + command.stderr);
      }
      const [code, sourceMap] = await Promise.all([readFile(output), readFile(output + ".map")]);
      if (!code.equals(expectations[0]!) || !sourceMap.equals(expectations[1]!)) {
        throw new Error(name + " emitted an unexpected benchmark artifact");
      }
      results[index]!.times.push(elapsed);
    }
  }
  return results;
}

function renderBenchmarks(results: Benchmark[]): string {
  if (results.length === 0) return "";
  const time = (milliseconds: number): string => (milliseconds / 1000).toFixed(3) + " s";
  return [
    "",
    "## VexaScript fixture compilation",
    "",
    "Five fresh CLI processes per backend built the same typed single-file VexaScript program.",
    "Measurements include startup, parsing, analysis, emission and writes. Both backends produced the expected JavaScript and source map.",
    "",
    "| Backend | Median | Minimum | Maximum |",
    "| --- | ---: | ---: | ---: |",
    ...results.map(({ name, times }) => {
      const sorted = [...times].sort((a, b) => a - b);
      return "| " + name + " | " + time(sorted[Math.floor(sorted.length / 2)]!) + " | " +
        time(sorted[0]!) + " | " + time(sorted.at(-1)!) + " |";
    }),
  ].join("\n") + "\n";
}

async function renderFixtureInventory(hasGo: boolean): Promise<string> {
  const fixtures = resolve("testFixtures", "parity");
  const cli = (JSON.parse(await readFile(join(fixtures, "cases.json"), "utf8")) as unknown[]).length;
  const lexer = (JSON.parse(await readFile(join(fixtures, "lexer", "cases.json"), "utf8")) as unknown[]).length;
  const consoleSamples = (JSON.parse(await readFile(join(fixtures, "samples.json"), "utf8")) as string[]).length;
  const sampleDirectories = await readdir(resolve("samples"), { withFileTypes: true });
  const expectedFiles = await Promise.all(sampleDirectories.filter((entry) => entry.isDirectory())
    .map((entry) => fileExists(resolve("samples", entry.name, "expected.txt"))));
  const allConsoleSamples = expectedFiles.filter(Boolean).length;
  const runtime = JSON.parse(await readFile(join(fixtures, "runtime", "cases.json"), "utf8")) as Array<{ go?: boolean }>;
  return [
    "",
    "## Shared fixture inventory",
    "",
    "| Corpus | TypeScript cases | Go cases |",
    "| --- | ---: | ---: |",
    "| CLI and protocol | " + cli + " | " + (hasGo ? cli : 0) + " |",
    "| Lexer | " + lexer + " | " + (hasGo ? lexer : 0) + " |",
    "| Repository console samples | " + allConsoleSamples + " | " + (hasGo ? consoleSamples : 0) + " |",
    "| Runtime integration | " + runtime.length + " | " + (hasGo ? runtime.filter((fixture) => fixture.go).length : 0) + " |",
    "",
    "The parity job reports CLI, lexer and runtime results. The test job reports console sample results.",
  ].join("\n") + "\n";
}

async function verifySample(compiler: string, cwd: string): Promise<void> {
  const output = join(cwd, "sample.mjs");
  const input = resolve("testFixtures", "sample.vx");
  const bundle = await runCommandCapture(process.execPath, [
    compiler, "bundle", input, "--platform", "node", "--out", output,
  ], { cwd });
  if (bundle.code !== 0) throw new Error(bundle.stderr || bundle.stdout || "Sample compilation failed");
  const execution = await runCommandCapture(process.execPath, [output], { cwd });
  const expected = await readFile(resolve("testFixtures", "parity", "self-host-sample.expected"), "utf8");
  if (execution.code !== 0 || execution.stderr || execution.stdout !== expected) {
    throw new Error("Generated compiler produced unexpected sample output\n" + execution.stdout + execution.stderr);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { go: { type: "string" }, report: { type: "string" } },
  });
  const temporary = await mkdtemp(join(resolve("node_modules"), ".vexa-self-host-ci-"));
  const stages: SelfHostCiStage[] = [];
  const failures: Error[] = [];
  let benchmarks: Benchmark[] = [];
  async function record<T>(name: string, operation: () => Promise<T>, detail: (result: T) => string): Promise<T | undefined> {
    const start = performance.now();
    try {
      const result = await operation();
      stages.push({ name, elapsedMilliseconds: performance.now() - start, status: "passed", detail: detail(result) });
      return result;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      failures.push(failure);
      stages.push({ name, elapsedMilliseconds: performance.now() - start, status: "failed", detail: failure.message });
      return undefined;
    }
  }

  try {
    const typeScriptSeed = {
      command: process.execPath,
      args: ["--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs", "./cli/cli.ts"],
    };
    const seeds = [
      { name: "TypeScript", seed: typeScriptSeed },
      ...(values.go ? [{ name: "Go", seed: { command: resolve(values.go), outputIsCanonical: false } }] : []),
    ];
    let typeScriptHash: string | undefined;
    for (const { name, seed } of seeds) {
      const backend = seed.outputIsCanonical === false ? name + " (esbuild seed)" : name;
      const cwd = join(temporary, name);
      const result = await record(backend + " bootstrap", async () =>
        selfHostCompiler({
          outputDir: cwd,
          roundTrips: 3,
          seed,
          onRoundTrip(generation, elapsedMilliseconds) {
            stages.push({ name: backend + " generation " + generation, elapsedMilliseconds, status: "passed", detail: "" });
          },
        }),
      (result) => "fixed point " + result.sha256);
      if (!result) continue;
      if (name === "TypeScript") {
        typeScriptHash = result.sha256;
      } else if (typeScriptHash) {
        await record("Cross-backend fixed point", async () => {
          if (result.sha256 !== typeScriptHash) throw new Error("Go and TypeScript reach different fixed points");
        }, () => "Both series produce identical VexaScript bundles");
      }
      await record(name + " sample", async () => {
        await verifySample(result.outputPaths.at(-1)!, cwd);
      }, () => "Compiled and ran sample.vx");
    }
    if (values.go) {
      benchmarks = await record("Native fixture comparison", () => benchmarkVexa(temporary, seeds),
        () => "Five builds per backend with byte-identical artifacts") ?? [];
    }
  } finally {
    const runner = (process.env["RUNNER_OS"] ?? platform()) + " " + arch() + " (" + release() +
      ", " + (cpus()[0]?.model ?? "unknown CPU") + ", Node " + process.version + ")";
    const summary = renderSelfHostSummary(stages, runner) + "\n" + renderBenchmarks(benchmarks)
      + await renderFixtureInventory(Boolean(values.go));
    console.log(summary);
    if (values.report) await writeFile(values.report, summary);
    const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryPath) await appendFile(summaryPath, summary);
    await rm(temporary, { recursive: true, force: true });
  }
  if (failures.length > 0) throw new AggregateError(failures, failures.map((error) => error.message).join("\n"));
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
