import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runCommandCapture } from "../cli/io";
import { selfHostCompiler, type CompilerSeed } from "../cli/selfHost";

export interface SelfHostCiStage {
  name: string;
  status: "passed" | "failed" | "pending";
  detail: string;
}

interface CompilationTiming {
  workload: string;
  typescript?: number;
  go?: number;
}

type CompilerBackend = "typescript" | "go";

function elapsedTime(milliseconds: number | undefined): string {
  return milliseconds === undefined ? "—" : (milliseconds / 1000).toFixed(3) + " s";
}

export function renderSelfHostSummary(
  stages: readonly SelfHostCiStage[],
  runner: string,
  timings: readonly CompilationTiming[],
): string {
  const failed = stages.some((stage) => stage.status === "failed");
  const pending = stages.some((stage) => stage.status === "pending");
  const status = failed ? "failed" : pending ? "checks passed, output parity incomplete" : "passed";
  return [
    "## Compilation times",
    "",
    "| Workload | TypeScript time | Go time |",
    "| --- | ---: | ---: |",
    ...timings.map(({ workload, typescript, go }) =>
      "| " + workload + " | " + elapsedTime(typescript) + " | " + elapsedTime(go) + " |"
    ),
    "",
    "Both compiler rows measure the first bundle. The TypeScript CLI starts via tsx in these rows.",
    "With type checks enabled, both CLIs validate the TypeScript project with tsc before writing the bundle.",
    "The example and Hello World rows are medians of five fresh processes per implementation. The TypeScript CLI runs as bundled JavaScript for these two rows.",
    "All timings include process startup and output writes. Checked compiler, example and Hello World bundles are compared byte for byte.",
    "",
    "## Self-hosting verification",
    "",
    "Status: **" + status + "** on " + runner + ".",
    "",
    ...stages.map(({ name, status, detail }) => "- **" + name + "** — " + status + ". " + detail.replaceAll("\n", " ")),
    "",
    "Generations 2 and 3 run the generated JavaScript compiler. Verification compares their output byte for byte.",
    "",
  ].join("\n");
}

async function measureBundle(
  seed: CompilerSeed,
  input: string,
  output: string,
  cwd: string,
): Promise<{ elapsed: number; bytes: Buffer }> {
  const started = performance.now();
  const command = await runCommandCapture(seed.command, [
    ...(seed.args ?? []), "bundle", input, "--platform", "node", "--out", output,
  ], { cwd });
  const elapsed = performance.now() - started;
  if (command.code !== 0) {
    throw new Error(command.stderr || command.stdout || "Failed to compile " + input);
  }
  return { elapsed, bytes: await readFile(output) };
}

async function benchmarkBundle(
  input: string,
  cwd: string,
  compilers: readonly { backend: CompilerBackend; seed: CompilerSeed }[],
): Promise<Partial<Record<CompilerBackend, number>>> {
  await mkdir(cwd, { recursive: true });
  const output = join(cwd, "benchmark.mjs");
  const times = compilers.map(() => [] as number[]);
  let expected: Buffer | undefined;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    for (let offset = 0; offset < compilers.length; offset += 1) {
      const index = (iteration + offset) % compilers.length;
      const { backend, seed } = compilers[index]!;
      await rm(output, { force: true });
      const { elapsed, bytes } = await measureBundle(seed, input, output, cwd);
      expected ??= bytes;
      if (!bytes.equals(expected)) {
        throw new Error(backend + " emitted a different benchmark bundle for " + input);
      }
      times[index]!.push(elapsed);
    }
  }
  return Object.fromEntries(compilers.map(({ backend }, index) => {
    const sorted = times[index]!.sort((a, b) => a - b);
    return [backend, sorted[Math.floor(sorted.length / 2)]!];
  }));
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
  const compilerTiming: CompilationTiming = { workload: "VexaScript compiler (transpile only)" };
  const checkedCompilerTiming: CompilationTiming = { workload: "VexaScript compiler (with type checks)" };
  const workloads: Array<CompilationTiming & { path: string }> = [
    { workload: "Collections example", path: resolve("samples", "collections", "main.vx") },
    { workload: "Hello World", path: resolve("testFixtures", "hello-world.vx") },
  ];
  async function record<T>(
    name: string,
    operation: () => Promise<T>,
    detail: (result: T) => string,
    required = true,
  ): Promise<T | undefined> {
    try {
      const result = await operation();
      const description = detail(result);
      if (description) stages.push({ name, status: "passed", detail: description });
      return result;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (required) failures.push(failure);
      stages.push({
        name, status: required ? "failed" : "pending", detail: failure.message,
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
      { name: "typescript", backend: "TypeScript", seed: typeScriptSeed },
    ];
    const esbuildBootstrap = values["esbuild-bootstrap"];
    const nativeGo = values.go;
    if (esbuildBootstrap) {
      seeds.push({
        name: "esbuild", backend: "Independent esbuild seed",
        seed: {
          command: resolve(esbuildBootstrap),
          outputIsCanonical: false,
          bundleArguments: (entry, output) => [entry, output],
        },
      });
    }
    if (nativeGo) {
      seeds.push({
        name: "native-go", backend: "Native Go",
        seed: { command: resolve(nativeGo), outputIsCanonical: false },
      });
    }
    let typeScriptHash: string | undefined;
    let typeScriptCompiler: string | undefined;
    for (const { name, backend, seed } of seeds) {
      const cwd = join(temporary, name);
      const result = await record(backend + " bootstrap", async () => {
        const generated = await selfHostCompiler({
          outputDir: cwd,
          roundTrips: 3,
          seed,
          onFirstCompilation(elapsedMilliseconds) {
            if (name === "typescript") compilerTiming.typescript = elapsedMilliseconds;
            if (name === "native-go") compilerTiming.go = elapsedMilliseconds;
          },
        });
        if (typeScriptHash && generated.sha256 !== typeScriptHash) {
          throw new Error("The bootstrap chains reached different fixed points");
        }
        const compiler = generated.outputPaths.at(-1)!;
        await verifySample(compiler, cwd);
        await verifySyntax(compiler, cwd);
        return generated;
      }, (result) => "Fixed point `" + result.sha256 + "`. Ran sample.vx and verified Monaco syntax.");
      if (!result) continue;
      if (name === "typescript") {
        typeScriptHash = result.sha256;
        typeScriptCompiler = result.outputPaths.at(-1);
      }
      if (name === "native-go" && typeScriptCompiler) {
        const firstNativeCompiler = result.outputPaths[0]!;
        await record("First Go compiler", async () => {
          await verifySample(firstNativeCompiler, cwd);
          await verifySyntax(firstNativeCompiler, cwd);
        }, () => "Ran sample.vx and verified Monaco syntax.");
        const canonicalCompiler = typeScriptCompiler;
        await record("First compiler bundle comparison", async () => {
          const [native, canonical] = await Promise.all([
            readFile(firstNativeCompiler), readFile(canonicalCompiler),
          ]);
          if (!native.equals(canonical)) {
            throw new Error(`Compiler bundles differ (${native.length} native Go bytes, ${canonical.length} TypeScript bytes)`);
          }
        }, () => "Go and TypeScript produced byte-identical bundles.", values["require-native-bootstrap"] ?? false);
      }
    }
    if (typeScriptCompiler) {
      const canonical = await readFile(typeScriptCompiler);
      const compilerEntry = resolve("cli", "cli-bin.ts");
      const checkedSeeds: Array<{ backend: CompilerBackend; seed: CompilerSeed }> = [{
        backend: "typescript", seed: typeScriptSeed,
      }];
      if (nativeGo) checkedSeeds.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      for (const { backend, seed } of checkedSeeds) {
        const elapsed = await record(backend + " compiler bundle with type checks", async () => {
          const output = join(temporary, "checked-" + backend + ".js");
          const measured = await measureBundle(seed, compilerEntry, output, process.cwd());
          if (!measured.bytes.equals(canonical)) {
            throw new Error(backend + " produced a different compiler bundle with type checks enabled");
          }
          return measured.elapsed;
        }, () => "Passed tsc and produced the fixed-point bundle.");
        if (elapsed !== undefined) checkedCompilerTiming[backend] = elapsed;
      }
      const compilers: Array<{ backend: CompilerBackend; seed: CompilerSeed }> = [{
        backend: "typescript",
        seed: { command: process.execPath, args: [typeScriptCompiler] },
      }];
      if (nativeGo) compilers.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      for (const [index, workload] of workloads.entries()) {
        const results = await record(workload.workload + " benchmark", () =>
          benchmarkBundle(workload.path, join(temporary, "benchmark-" + index), compilers),
        () => "");
        if (results) Object.assign(workload, results);
      }
    }
  } finally {
    const runner = (process.env["RUNNER_OS"] ?? platform()) + " " + arch() + " (" + release() +
      ", " + (cpus()[0]?.model ?? "unknown CPU") + ", Node " + process.version + ")";
    const summary = renderSelfHostSummary(stages, runner, [compilerTiming, checkedCompilerTiming, ...workloads]);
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
