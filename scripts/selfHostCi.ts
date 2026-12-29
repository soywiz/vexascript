import { access, appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import "../vexa-ts/cli/localVfs";
import { createBundledModuleArtifacts, usesExternalTypeScriptCheck } from "../vexa-ts/cli/cliShared";
import { runCommandCapture } from "../vexa-ts/cli/io";
import { selfHostCompiler, type CompilerSeed } from "../vexa-ts/cli/bootstrap/selfHost";
import { loadProject } from "../vexa-ts/compiler/project/project";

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
  typescript6?: CompilationMeasurement;
  typescript7?: CompilationMeasurement;
}

type CompilerBackend = "typescript" | "go";
type OfficialTypeScriptBackend = "typescript6" | "typescript7";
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
  officialVersions: readonly string[] = [],
): string {
  const failed = stages.some((stage) => stage.status === "failed");
  const pending = stages.some((stage) => stage.status === "pending");
  const status = failed ? "failed" : pending ? "checks passed, output parity incomplete" : "passed";
  return [
    "## Compilation times",
    "",
    "| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...timings.map(({ workload, typescript, go, typescript6, typescript7 }) =>
      "| " + [workload, ...[typescript, go, typescript6, typescript7].map(elapsedTime)].join(" | ") + " |"
    ),
    "",
    "VexaScript uses `--transpile-only` for unchecked builds and its own checker for checked builds. It emits a single JavaScript bundle.",
    "The official TypeScript compilers use `--noCheck` for unchecked builds and emit JavaScript per file. Both use the same compiler sources as the VexaScript checked build. The Collections and Hello World rows time VexaScript on `.vx` inputs.",
    ...(officialVersions.length > 0 ? ["Official versions measured: " + officialVersions.join(", ") + "."] : []),
    "Compiler cells time one fresh process. VexaScript's TypeScript CLI starts via tsx. The VexaScript compiler rows use the same entrypoint, including modules the normal entrypoint loads dynamically.",
    "A diagnostic count means the checked compilation failed its CI requirement.",
    "Collections and Hello World cells use the median of five fresh processes per mode and implementation. VexaScript's TypeScript CLI runs as bundled JavaScript for these workloads.",
    "Successful VexaScript benchmark bundles for the same entrypoint are compared byte for byte across implementations and modes.",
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
): Promise<{ measurements: BackendMeasurements; bundle: Buffer | undefined; differentBundles: Set<string> }> {
  if (usesExternalTypeScriptCheck(input, !options.transpileOnly)) {
    throw new Error("Checked benchmarks require an entrypoint that uses the VexaScript checker");
  }
  await mkdir(directory, { recursive: true });
  const output = join(directory, "benchmark.mjs");
  const args = ["bundle", input, "--platform", "node", "--out", output];
  if (options.transpileOnly) args.push("--transpile-only");
  const times = compilers.map(() => [] as CompilationMeasurement[]);
  const differentBundles = new Set<string>();
  let bundle = options.expected;
  for (let iteration = 0; iteration < (options.runs ?? 5); iteration += 1) {
    for (let offset = 0; offset < compilers.length; offset += 1) {
      const index = (iteration + offset) % compilers.length;
      const { backend, seed } = compilers[index]!;
      await rm(output, { force: true });
      const started = performance.now();
      const command = await runCommandCapture(seed.command, [...(seed.args ?? []), ...args], { cwd: options.cwd ?? directory });
      const milliseconds = performance.now() - started;
      const codes = options.reportDiagnostics
        ? [...command.stderr.matchAll(/^.+ - (?:error|warning) (MYL\d{4}):/gm)].map((match) => match[1]!)
        : [];
      if (command.code !== 0) {
        if (options.reportDiagnostics && command.code === 1 && codes.length > 0 &&
            codes.every((code) => code.startsWith("MYL2")) && /\nCompilation failed for [^\n]+\s*$/.test(command.stderr)) {
          times[index]!.push({ milliseconds, diagnostics: codes.length });
          process.stderr.write(command.stderr);
          continue;
        }
        throw new Error(backend + " failed to compile " + input + "\n" + (command.stderr || command.stdout));
      }
      const bytes = await readFile(output);
      bundle ??= bytes;
      if (!bytes.equals(bundle)) differentBundles.add(backend);
      if (codes.length > 0) process.stderr.write(command.stderr);
      times[index]!.push({ milliseconds, diagnostics: codes.length });
    }
  }
  const measurements = Object.fromEntries(compilers.map(({ backend }, index) => {
    const sorted = times[index]!.sort((a, b) => a.milliseconds - b.milliseconds);
    return [backend, sorted[Math.floor(sorted.length / 2)]!];
  }));
  return { measurements, bundle, differentBundles };
}

function requireMatchingBenchmarkBundles(differentBundles: ReadonlySet<string>, input: string): void {
  if (differentBundles.size > 0) {
    throw new Error("Different benchmark bundles for " + input + " (" + [...differentBundles].join(", ") + ")");
  }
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
  const expected = await readFile(resolve("shared", "syntax-assets", "monaco.txt"), "utf8");
  if (syntax.code !== 0 || syntax.stderr || syntax.stdout !== expected) {
    throw new Error("Generated compiler produced unexpected Monaco syntax\n" + syntax.stderr);
  }
}

async function compilerBenchmarkSources(): Promise<string[]> {
  const compiler = resolve("vexa-ts", "cli", "cli-bin.ts");
  const bundle = await createBundledModuleArtifacts(compiler, "optimized", await loadProject(compiler), {}, {
    typeCheck: false, externalDependencyStrategy: "node-require",
  });
  if (bundle.errors.length > 0) {
    throw new Error(bundle.errors.join("\n"));
  }
  const sources = [...new Set(bundle.watchedFiles)].filter((file) => {
    const repositoryPath = relative(process.cwd(), file).split(sep).join("/");
    return /^vexa-ts\/(cli|compiler)\/.+\.tsx?$/.test(repositoryPath);
  }).sort();
  if (!sources.includes(compiler)) {
    throw new Error("The compiler bundle did not report its entrypoint as a source file");
  }
  return sources;
}

async function writeCheckedCompilerEntry(directory: string, sources: readonly string[]): Promise<string> {
  const bootstrap = resolve("vexa-ts", "cli", "cli-bin.ts");
  const sourceSpecifier = (file: string): string => JSON.stringify(relative(directory, file).split(sep).join("/"));
  // Include all compiler sources in semantic analysis without starting their
  // modules early. In particular, cli.ts must run through cli-bin.ts.
  const imports = sources.filter((file) => file !== bootstrap)
    .map((file) => `  await import(${sourceSpecifier(file)})`);
  const entry = join(directory, "checked-compiler.vx");
  await writeFile(entry, [
    `import ${sourceSpecifier(bootstrap)}`,
    "async fun checkedCompilerSources(): Promise<void> {",
    ...imports,
    "}",
    "",
  ].join("\n"));
  return entry;
}

async function writeOfficialCompilerProject(directory: string, sources: readonly string[]): Promise<string> {
  const path = join(directory, "tsconfig.typescript-benchmark.json");
  await writeFile(path, JSON.stringify({
    extends: resolve("tsconfig.json"),
    files: [...sources, resolve("vexa-ts", "compiler/textModules.d.ts")],
    include: [],
    compilerOptions: {
      // TypeScript 7 removes baseUrl. Both reference compilers can use paths.
      baseUrl: null,
      paths: { "compiler/*": [resolve("vexa-ts", "compiler", "*")] },
      rootDir: process.cwd(),
      rewriteRelativeImportExtensions: true,
      noEmitOnError: true,
    },
  }));
  return path;
}

async function benchmarkOfficialTypeScript(
  executable: string,
  project: string,
  outDir: string,
  transpileOnly: boolean,
): Promise<CompilationMeasurement> {
  const args = ["--project", project, "--outDir", outDir, "--pretty", "false"];
  if (transpileOnly) args.push("--noCheck");
  const started = performance.now();
  const result = await runCommandCapture(executable, args, { cwd: process.cwd() });
  const milliseconds = performance.now() - started;
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout || "The official TypeScript compiler failed");
  }
  await access(join(outDir, "vexa-ts", "cli", "cli-bin.js"));
  return { milliseconds };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      go: { type: "string" },
      "esbuild-bootstrap": { type: "string" },
      "typescript-6": { type: "string" },
      "typescript-7": { type: "string" },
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
  const officialVersions: string[] = [];
  const compilerTiming: CompilationTiming = { workload: "VexaScript compiler (transpile only)" };
  const checkedCompiler: CompilationTiming = { workload: "VexaScript compiler (with type checks)" };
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
      args: ["--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs", "./vexa-ts/cli/cli.ts"],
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
    const officialCompilers: readonly [OfficialTypeScriptBackend, number, string | undefined][] = [
      ["typescript6", 6, values["typescript-6"]],
      ["typescript7", 7, values["typescript-7"]],
    ];
    const hasOfficialCompiler = officialCompilers.some(([, , executable]) => executable !== undefined);
    const sources = typeScriptCompiler || hasOfficialCompiler
      ? await record("Compiler benchmark sources", compilerBenchmarkSources, () => "")
      : undefined;
    const officialProject = sources && hasOfficialCompiler
      ? await record("Official TypeScript benchmark project", () => writeOfficialCompilerProject(temporary, sources), () => "")
      : undefined;
    if (officialProject) {
      for (const [backend, major, path] of officialCompilers) {
        if (path === undefined) continue;
        const executable = resolve(path);
        const version = await record("TypeScript " + major + " version", async () => {
          const result = await runCommandCapture(executable, ["--version"], { cwd: process.cwd() });
          const version = result.stdout.trim().replace(/^Version /, "");
          if (result.code !== 0 || !version.startsWith(major + ".")) {
            throw new Error("Expected TypeScript " + major + " at " + executable + "\n" + (result.stderr || result.stdout));
          }
          return version;
        }, () => "");
        if (!version) continue;
        officialVersions.push("TypeScript " + version);
        for (const { timing, transpileOnly } of [
          { timing: compilerTiming, transpileOnly: true },
          { timing: checkedCompiler, transpileOnly: false },
        ]) {
          const outDir = join(temporary, backend + (transpileOnly ? "-unchecked" : "-checked"));
          const measurement = await record("TypeScript " + version + " for " + timing.workload,
            () => benchmarkOfficialTypeScript(executable, officialProject, outDir, transpileOnly), () => "");
          if (measurement) timing[backend] = measurement;
        }
      }
    }
    if (typeScriptCompiler) {
      const sourceCompilers: BenchmarkCompiler[] = [{ backend: "typescript", seed: typeScriptSeed }];
      if (nativeGo) sourceCompilers.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      if (sources) {
        const entry = await record("Compiler benchmark entrypoint", () => writeCheckedCompilerEntry(temporary, sources), () => "");
        const unchecked = entry && await record("Compiler bundles without semantic checks", async () => {
          const result = await benchmarkBundle(entry, join(temporary, "unchecked-compiler"), sourceCompilers, {
            transpileOnly: true, cwd: process.cwd(), runs: 1,
          });
          Object.assign(compilerTiming, result.measurements);
          requireMatchingBenchmarkBundles(result.differentBundles, entry);
          return result;
        }, () => "");
        if (entry) await record("Checked compiler bundles", async () => {
          const directory = join(temporary, "checked-compiler");
          const checked = await benchmarkBundle(entry, directory, sourceCompilers, {
            transpileOnly: false, cwd: process.cwd(), runs: 1, reportDiagnostics: true, expected: unchecked?.bundle,
          });
          Object.assign(checkedCompiler, checked.measurements);
          const failures = sourceCompilers.flatMap(({ backend }) => {
            const diagnostics = checked.measurements[backend]?.diagnostics ?? 0;
            return diagnostics > 0 ? [backend + ": " + diagnostics] : [];
          });
          if (failures.length > 0) {
            throw new Error("VexaScript compiler checks reported diagnostics (" + failures.join(", ") + ")");
          }
          requireMatchingBenchmarkBundles(checked.differentBundles, entry);
          const compiler = join(directory, "benchmark.mjs");
          await verifySample(compiler, directory);
          await verifySyntax(compiler, directory);
        }, () => sourceCompilers.length > 1
          ? "Both VexaScript checkers reported zero diagnostics, emitted byte-identical bundles, and passed the sample and Monaco syntax checks."
          : "The TypeScript implementation reported zero diagnostics, emitted the compiler bundle, and passed the sample and Monaco syntax checks.");
      }

      const compilers: BenchmarkCompiler[] = [{
        backend: "typescript",
        seed: { command: process.execPath, args: [typeScriptCompiler] },
      }];
      if (nativeGo) compilers.push({ backend: "go", seed: { command: resolve(nativeGo) } });
      for (const [index, workload] of workloads.entries()) {
        let expected: Buffer | undefined;
        for (const { transpileOnly, timing } of workload.modes) {
          await record(timing.workload + " benchmark", async () => {
            const result = await benchmarkBundle(
              workload.path, join(temporary, "benchmark-" + index), compilers, { transpileOnly, expected }
            );
            Object.assign(timing, result.measurements);
            requireMatchingBenchmarkBundles(result.differentBundles, workload.path);
            expected ??= result.bundle;
          }, () => "");
        }
      }
    }
  } finally {
    const runner = (process.env["RUNNER_OS"] ?? platform()) + " " + arch() + " (" + release() +
      ", " + (cpus()[0]?.model ?? "unknown CPU") + ", Node " + process.version + ")";
    const summary = renderSelfHostSummary(stages, runner, timings, officialVersions);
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
