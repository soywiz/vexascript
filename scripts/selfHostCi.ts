import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import "../cli/localVfs";
import { createBundledModuleArtifacts, usesExternalTypeScriptCheck } from "../cli/cliShared";
import { runCommandCapture } from "../cli/io";
import { selfHostCompiler, type CompilerSeed } from "../cli/selfHost";
import { loadProject } from "../compiler/project";

export interface SelfHostCiStage {
  name: string;
  status: "passed" | "failed" | "pending";
  detail: string;
}

interface CompilationMeasurement {
  milliseconds: number;
  diagnostics?: number;
}

interface CompilationTiming {
  workload: string;
  typescript?: CompilationMeasurement;
  go?: CompilationMeasurement;
}

type CompilerBackend = "typescript" | "go";
type BackendMeasurements = Partial<Record<CompilerBackend, CompilationMeasurement>>;
type BenchmarkCompiler = { backend: CompilerBackend; seed: CompilerSeed };

function elapsedTime(measurement: CompilationMeasurement | undefined): string {
  if (!measurement) return "—";
  const elapsed = (measurement.milliseconds / 1000).toFixed(3) + " s";
  return measurement.diagnostics ? `${elapsed} (${measurement.diagnostics} diagnostics)` : elapsed;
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
    "Transpile-only rows use `--transpile-only`. Checked rows omit that option and use each implementation's VexaScript checker.",
    "Measurements include startup, parsing, semantic analysis, and JavaScript output on successful builds.",
    "The compiler rows time one invocation per implementation. The TypeScript CLI starts via tsx. The transpile-only row uses the normal compiler entrypoint.",
    "The checked row uses a shared VexaScript entrypoint that statically imports the compiler's bundled TypeScript sources, including modules the normal entrypoint loads dynamically.",
    "A diagnostic count marks a timed rejection before emission.",
    "The Collections and Hello World rows use the median of five fresh processes per mode and implementation. The TypeScript CLI runs as bundled JavaScript for these workloads.",
    "Successful benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.",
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

async function benchmarkBundle(
  input: string,
  directory: string,
  compilers: readonly BenchmarkCompiler[],
  options: {
    transpileOnly: boolean;
    cwd?: string;
    runs?: number;
    reportDiagnostics?: boolean;
    expected?: Buffer;
  },
): Promise<{ measurements: BackendMeasurements; bundle: Buffer | undefined }> {
  if (usesExternalTypeScriptCheck(input, !options.transpileOnly)) {
    throw new Error("Checked benchmarks require an entrypoint that uses the VexaScript checker");
  }
  await mkdir(directory, { recursive: true });
  const output = join(directory, "benchmark.mjs");
  const args = ["bundle", input, "--platform", "node", "--out", output];
  if (options.transpileOnly) args.push("--transpile-only");
  const times = compilers.map(() => [] as CompilationMeasurement[]);
  let bundle = options.expected;
  for (let iteration = 0; iteration < (options.runs ?? 5); iteration += 1) {
    for (let offset = 0; offset < compilers.length; offset += 1) {
      const index = (iteration + offset) % compilers.length;
      const { backend, seed } = compilers[index]!;
      await rm(output, { force: true });
      const started = performance.now();
      const command = await runCommandCapture(seed.command, [...(seed.args ?? []), ...args], { cwd: options.cwd ?? directory });
      const milliseconds = performance.now() - started;
      if (command.code !== 0) {
        const codes = [...command.stderr.matchAll(/^.+ - error (MYL\d{4}):/gm)].map((match) => match[1]!);
        if (options.reportDiagnostics && command.code === 1 && codes.length > 0 &&
            codes.every((code) => code.startsWith("MYL2")) && /\nCompilation failed for [^\n]+\s*$/.test(command.stderr)) {
          times[index]!.push({ milliseconds, diagnostics: codes.length });
          continue;
        }
        throw new Error(backend + " failed to compile " + input + "\n" + (command.stderr || command.stdout));
      }
      const bytes = await readFile(output);
      bundle ??= bytes;
      if (!bytes.equals(bundle)) {
        throw new Error(backend + " emitted a different benchmark bundle for " + input);
      }
      times[index]!.push({ milliseconds });
    }
  }
  const measurements = Object.fromEntries(compilers.map(({ backend }, index) => {
    const sorted = times[index]!.sort((a, b) => a.milliseconds - b.milliseconds);
    return [backend, sorted[Math.floor(sorted.length / 2)]!];
  }));
  return { measurements, bundle };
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

async function writeCheckedCompilerEntry(directory: string): Promise<string> {
  const compiler = resolve("cli", "cli-bin.ts");
  const bundle = await createBundledModuleArtifacts(compiler, "optimized", await loadProject(compiler), {}, {
    typeCheck: false, externalDependencyStrategy: "node-require",
  });
  if (bundle.errors.length > 0) {
    throw new Error(bundle.errors.join("\n"));
  }
  const sources = [...new Set(bundle.watchedFiles)].filter((file) => {
    const repositoryPath = relative(process.cwd(), file).split(sep).join("/");
    return /^(cli|compiler)\/.+\.tsx?$/.test(repositoryPath);
  }).sort();
  if (!sources.includes(compiler)) {
    throw new Error("The compiler bundle did not report its entrypoint as a source file");
  }
  const imports = sources.map((file) => `import ${JSON.stringify(relative(directory, file).split(sep).join("/"))}\n`);
  const entry = join(directory, "checked-compiler.vx");
  await writeFile(entry, imports.join(""));
  return entry;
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
  const checkedCompiler: CompilationTiming = { workload: "VexaScript compiler (with VexaScript checks)" };
  const workloads = [
    { workload: "Collections example", path: resolve("samples", "collections", "main.vx") },
    { workload: "Hello World", path: resolve("testFixtures", "hello-world.vx") },
  ].map(({ workload, path }) => ({
    path,
    modes: [
      { transpileOnly: true, timing: { workload: workload + " (transpile only)" } },
      { transpileOnly: false, timing: { workload: workload + " (with VexaScript checks)" } },
    ],
  }));
  const timings = [compilerTiming, checkedCompiler, ...workloads.flatMap(({ modes }) => modes.map(({ timing }) => timing))];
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
            if (name === "typescript") compilerTiming.typescript = { milliseconds: elapsedMilliseconds };
            if (name === "native-go") compilerTiming.go = { milliseconds: elapsedMilliseconds };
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
      const sourceCompilers: BenchmarkCompiler[] = [{ backend: "typescript", seed: typeScriptSeed }];
      if (nativeGo) sourceCompilers.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      const checked = await record(checkedCompiler.workload + " benchmark", async () => {
        const entry = await writeCheckedCompilerEntry(temporary);
        return benchmarkBundle(entry, join(temporary, "checked-compiler"), sourceCompilers, {
          transpileOnly: false, cwd: process.cwd(), runs: 1, reportDiagnostics: true,
        });
      }, () => "");
      if (checked) Object.assign(checkedCompiler, checked.measurements);

      const compilers: BenchmarkCompiler[] = [{
        backend: "typescript",
        seed: { command: process.execPath, args: [typeScriptCompiler] },
      }];
      if (nativeGo) compilers.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      for (const [index, workload] of workloads.entries()) {
        let expected: Buffer | undefined;
        for (const { transpileOnly, timing } of workload.modes) {
          const results = await record(timing.workload + " benchmark", () =>
            benchmarkBundle(workload.path, join(temporary, "benchmark-" + index), compilers, { transpileOnly, expected }),
          () => "");
          if (results) {
            Object.assign(timing, results.measurements);
            expected ??= results.bundle;
          }
        }
      }
    }
  } finally {
    const runner = (process.env["RUNNER_OS"] ?? platform()) + " " + arch() + " (" + release() +
      ", " + (cpus()[0]?.model ?? "unknown CPU") + ", Node " + process.version + ")";
    const summary = renderSelfHostSummary(stages, runner, timings);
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
