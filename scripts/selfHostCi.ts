import { appendFile, mkdir, readdir, readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runCommandCapture } from "../cli/io";
import { stageParityFiles, type ParitySetupFile } from "../cli/parityFiles";
import { selfHostCompiler, type CompilerSeed } from "../cli/selfHost";
import { fileExists } from "../compiler/utils/fs";

export interface SelfHostCiStage {
  name: string;
  elapsedMilliseconds: number;
  status: "passed" | "failed" | "pending";
  detail: string;
}

function summaryCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

export function renderSelfHostSummary(
  stages: readonly SelfHostCiStage[],
  runner: string,
): string {
  const failed = stages.some((stage) => stage.status === "failed");
  const pending = stages.some((stage) => stage.status === "pending");
  const status = failed ? "failed" : pending ? "checks passed, output parity incomplete" : "passed";
  const includesEsbuild = stages.some((stage) => stage.name.startsWith("esbuild (Go API)"));
  return [
    "## VexaScript JavaScript self-hosting",
    "",
    "Status: **" + status + "** on " + runner + ".",
    "",
    "| Stage | Wall time | Status | Result |",
    "| --- | ---: | --- | --- |",
    ...stages.map((stage) =>
      "| " + summaryCell(stage.name) + " | " + (stage.elapsedMilliseconds / 1000).toFixed(3) + " s" +
      " | " + stage.status + " | " + summaryCell(stage.detail) + " |"
    ),
    "",
    "Each generation is a fresh process. Times include process startup and output writes.",
    "The first generation bundles the VexaScript compiler's TypeScript sources with semantic checks disabled.",
    "Subsequent generations run the generated JavaScript VexaScript compiler.",
    ...(includesEsbuild ? [
      "",
      "The esbuild seed uses the independent esbuild Go API. The native Go bootstrap uses the VexaScript Go CLI.",
    ] : []),
    "",
    "Fixed-point checks compare the generated VexaScript bundles byte for byte.",
  ].join("\n");
}

interface BenchmarkFixture {
  name: string;
  args: string[];
  setup: ParitySetupFile[];
  files: Record<string, string>;
}

interface Benchmark {
  backend: string;
  times: number[];
}

interface BenchmarkReport {
  workload: string;
  results: Benchmark[];
}

async function benchmarkFixture(
  root: string,
  cwd: string,
  fixture: BenchmarkFixture,
  compilers: readonly { name: string; seed: CompilerSeed }[],
): Promise<Benchmark[]> {
  await mkdir(cwd, { recursive: true });
  await stageParityFiles(root, cwd, fixture.setup);
  const artifacts = await Promise.all(Object.entries(fixture.files).map(async ([output, expected]) => ({
    path: join(cwd, output),
    expected: await readFile(join(root, expected)),
  })));
  const results: Benchmark[] = compilers.map(({ name }) => ({ backend: name, times: [] }));
  for (let iteration = 0; iteration < 5; iteration += 1) {
    for (let offset = 0; offset < compilers.length; offset += 1) {
      const index = (iteration + offset) % compilers.length;
      const { name, seed } = compilers[index]!;
      await Promise.all(artifacts.map(({ path }) => rm(path, { force: true })));
      const started = performance.now();
      const command = await runCommandCapture(seed.command, [...(seed.args ?? []), ...fixture.args], { cwd });
      const elapsed = performance.now() - started;
      if (command.code !== 0) {
        throw new Error(name + " failed to compile " + fixture.name + "\n" + command.stderr);
      }
      for (const { path, expected } of artifacts) {
        if (!(await readFile(path)).equals(expected)) {
          throw new Error(name + " emitted an unexpected benchmark artifact " + path);
        }
      }
      results[index]!.times.push(elapsed);
    }
  }
  return results;
}

function renderBenchmarks(reports: BenchmarkReport[]): string {
  if (reports.length === 0) return "";
  const time = (milliseconds: number): string => (milliseconds / 1000).toFixed(3) + " s";
  return [
    "",
    "## Native compiler benchmarks on VexaScript inputs",
    "",
    "Five fresh CLI processes per backend built each workload. The TypeScript backend uses the self-hosted JavaScript compiler.",
    "Measurements include process startup, compilation and writes. The resulting artifacts were checked byte for byte.",
    "",
    "| Workload | Backend | Median | Minimum | Maximum |",
    "| --- | --- | ---: | ---: | ---: |",
    ...reports.flatMap(({ workload, results }) => results.map(({ backend, times }) => {
      const sorted = [...times].sort((a, b) => a - b);
      return "| " + workload + " | " + backend + " | " + time(sorted[Math.floor(sorted.length / 2)]!) + " | " +
        time(sorted[0]!) + " | " + time(sorted.at(-1)!) + " |";
    })),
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

async function verifySyntax(compiler: string, cwd: string): Promise<void> {
  const syntax = await runCommandCapture(process.execPath, [compiler, "syntax", "--monaco"], { cwd });
  const expected = await readFile(resolve("compiler", "syntax-assets", "monaco.txt"), "utf8");
  if (syntax.code !== 0 || syntax.stderr || syntax.stdout !== expected) {
    throw new Error("Generated compiler produced unexpected Monaco syntax\n" + syntax.stderr);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      go: { type: "string" },
      "esbuild-bootstrap": { type: "string" },
      "require-native-bootstrap": { type: "boolean" },
      report: { type: "string" },
    },
  });
  if (values["require-native-bootstrap"] && !values.go) {
    throw new Error("--require-native-bootstrap requires --go");
  }
  const temporary = await mkdtemp(join(resolve("node_modules"), ".vexa-self-host-ci-"));
  const stages: SelfHostCiStage[] = [];
  const failures: Error[] = [];
  const benchmarks: BenchmarkReport[] = [];
  async function record<T>(
    name: string,
    operation: () => Promise<T>,
    detail: (result: T) => string,
    required = true,
  ): Promise<T | undefined> {
    const start = performance.now();
    try {
      const result = await operation();
      stages.push({ name, elapsedMilliseconds: performance.now() - start, status: "passed", detail: detail(result) });
      return result;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (required) failures.push(failure);
      stages.push({
        name, elapsedMilliseconds: performance.now() - start,
        status: required ? "failed" : "pending", detail: failure.message,
      });
      return undefined;
    }
  }

  try {
    const typeScriptSeed = {
      command: process.execPath,
      args: ["--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs", "./cli/cli.ts"],
    };
    const seeds: Array<{ name: string; backend: string; seed: CompilerSeed }> = [
      { name: "typescript", backend: "VexaScript (TypeScript implementation)", seed: typeScriptSeed },
    ];
    const esbuildBootstrap = values["esbuild-bootstrap"];
    const nativeGo = values.go;
    if (esbuildBootstrap) {
      seeds.push({
        name: "esbuild", backend: "esbuild (Go API)",
        seed: {
          command: resolve(esbuildBootstrap),
          outputIsCanonical: false,
          bundleArguments: (entry, output) => [entry, output],
        },
      });
    }
    if (nativeGo) {
      seeds.push({
        name: "native-go", backend: "VexaScript (native Go implementation)",
        seed: { command: resolve(nativeGo), outputIsCanonical: false },
      });
    }
    let typeScriptHash: string | undefined;
    let typeScriptCompiler: string | undefined;
    for (const { name, backend, seed } of seeds) {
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
      if (name === "typescript") {
        typeScriptHash = result.sha256;
        typeScriptCompiler = result.outputPaths.at(-1);
      } else if (typeScriptHash) {
        await record(backend + " fixed point compared with TypeScript", async () => {
          if (result.sha256 !== typeScriptHash) throw new Error("The bootstrap chains reached different fixed points");
        }, () => "Both series produce identical VexaScript bundles");
      }
      await record(backend + " generated compiler sample and syntax", async () => {
        await verifySample(result.outputPaths.at(-1)!, cwd);
        await verifySyntax(result.outputPaths.at(-1)!, cwd);
      }, () => "Compiled and ran sample.vx and verified Monaco syntax");
      if (name === "native-go" && typeScriptCompiler) {
        await record("Native Go first-generation compiler sample and syntax", async () => {
          await verifySample(result.outputPaths[0]!, cwd);
          await verifySyntax(result.outputPaths[0]!, cwd);
        }, () => "Compiled and ran sample.vx and verified Monaco syntax");
        const canonicalCompiler = typeScriptCompiler;
        await record("Native Go first generation compared with TypeScript", async () => {
          const [native, canonical] = await Promise.all([
            readFile(result.outputPaths[0]!), readFile(canonicalCompiler),
          ]);
          if (!native.equals(canonical)) {
            throw new Error(`Compiler bundles differ (${native.length} native Go bytes, ${canonical.length} TypeScript bytes)`);
          }
        }, () => "The executable compiler bundles are byte-identical", values["require-native-bootstrap"] ?? false);
      }
    }
    if (values.go && typeScriptCompiler) {
      const compilers = [
        { name: "TypeScript implementation (bundled JavaScript)", seed: { command: process.execPath, args: [typeScriptCompiler] } },
        { name: "Go implementation (native)", seed: { command: resolve(values.go) } },
      ];
      const root = resolve("testFixtures", "parity");
      const fixtures = JSON.parse(await readFile(join(root, "cases.json"), "utf8")) as BenchmarkFixture[];
      for (const [fixtureName, workload] of [
        ["build", "Typed single file"],
        ["package-bundle", "Mixed Node package bundle"],
      ] as const) {
        const results = await record(workload + " benchmark", async () => {
          const fixture = fixtures.find(({ name }) => name === fixtureName);
          if (!fixture) throw new Error("Missing benchmark fixture " + fixtureName);
          return benchmarkFixture(root, join(temporary, "benchmark-" + fixtureName), fixture, compilers);
        }, () => "Five builds per backend with byte-identical artifacts");
        if (results) benchmarks.push({ workload, results });
      }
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
