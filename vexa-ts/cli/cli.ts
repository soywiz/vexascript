import "./localVfs";
import { Command } from "./command";
import { testTypeDeclarations } from "../compiler/runtime/testDeclarations";
import { transpile, type TranspileDiagnostic, type TranspileTarget, type TranspileResult } from "../compiler/runtime/transpile";
import { LANGUAGE_CLI_BIN, LANGUAGE_FILE_EXTENSION } from "../compiler/language";
import { loadProject } from "../compiler/project/project";
import { SYNTAX_TARGETS } from "../compiler/syntax/syntaxTargets";
import { COMPILER_VERSION } from "../compiler/compilerVersion";
import { resolve } from "../compiler/utils/path";
import { vfs } from "../compiler/vfs";
import {
  ambientDeclarationsForProject,
  createBundledModuleArtifacts,
  globalDeclarationsForProject,
  resolveProjectEntrypoint,
  resolveServeBundleInput
} from "./cliShared";
import { ensureRuntimeDependencies } from "./deps";
import {
  astForCli,
  exitAfterStdio,
  executeJavaScriptModule,
  isBootstrappedCliExecution,
  isDirectModuleExecution,
  openUrlInDefaultBrowser,
  resolveSourceImportsForCli,
  runCommand as runProcessCommand,
  runAsyncMain,
  runtimePid,
  startLanguageServer,
  startMcpServer,
  startServe,
  tokenizeForCli
} from "./io";
import { JsxOptions, printDiagnostics, buildFile, bundleFile } from "./compile";
import { buildDirectory } from "./directory";
import { initializeProject } from "./init";
import { formatFile } from "./format";
import { printSyntax } from "./syntax";

/** Thrown when diagnostics have already been printed; the top-level handler should exit silently. */
export class DiagnosticError extends Error {
  constructor() { super("Compilation failed"); this.name = "DiagnosticError"; }
}

class BuildOptions {
  constructor(public target: TranspileTarget, public jsxOptions: JsxOptions) {}
}

async function runLanguageServer(): Promise<void> {
  await startLanguageServer();
}

function hasLspTransportArg(argv: string[]): boolean {
  for (const arg of argv) {
    if (arg === "--stdio" || arg === "--node-ipc" || arg.startsWith("--socket")) {
      return true;
    }
  }
  return false;
}

export function ensureLspTransportArg(argv: string[]): string[] {
  if (hasLspTransportArg(argv)) {
    return argv;
  }
  return [...argv, "--stdio"];
}

type RunRuntime = "node" | "deno";

export async function runFile(
  input: string,
  target: TranspileTarget = "conservative",
  runtime: RunRuntime = "node"
): Promise<void> {
  const sourcePath = resolve(process.cwd(), input);
  const project = await loadProject(sourcePath);
  await ensureRuntimeDependencies(project);
  const result = await createBundledModuleArtifacts(sourcePath, target, project, new JsxOptions(), {
    externalDependencyStrategy: runtime === "node" ? "node-require" : "runtime-error"
  });
  await executeCompiled(result.code, result.warnings, result.errors, undefined, result.diagnostics, sourcePath, runtime);
}

async function compileTestSource(source: string, sourcePath: string, outputPath: string): Promise<TranspileResult> {
  const project = await loadProject(sourcePath);
  const ambientDeclarations = await ambientDeclarationsForProject(sourcePath, project);
  ambientDeclarations.push(...testTypeDeclarations());
  const globalDeclarations = await globalDeclarationsForProject(project);
  const imported = await resolveSourceImportsForCli(
    source,
    sourcePath,
    [...ambientDeclarations, ...globalDeclarations]
  );
  const result = transpile(source, {
    sourceFilePath: sourcePath,
    outputFilePath: outputPath,
    target: "conservative",
    ambientDeclarations: [...ambientDeclarations, ...globalDeclarations],
    externalDeclarations: imported.externalDeclarations,
    importedSymbols: imported.importedSymbols,
    extensionBindings: imported.extensionBindings,
    ...(project?.decorators ?? {}),
    ...(project?.jsxFactory ? { jsxFactory: project.jsxFactory } : {}),
    ...(project?.jsxFragmentFactory ? { jsxFragmentFactory: project.jsxFragmentFactory } : {})
  });
  if (result.errors.length > 0) {
    printDiagnostics(result.errors, result.diagnostics, sourcePath);
    throw new DiagnosticError();
  }
  for (const warning of result.warnings) console.warn(`warning: ${warning}`);
  return result;
}

async function executeCompiled(
  code: string,
  warnings: string[],
  errors: string[],
  sourceMap: string | undefined,
  diagnostics: TranspileDiagnostic[] | undefined,
  sourcePath: string,
  runtime: RunRuntime = "node"
): Promise<void> {
  if (errors.length > 0) {
    printDiagnostics(errors, diagnostics, sourcePath);
    throw new DiagnosticError();
  }
  if (runtime === "node") {
    await executeJavaScriptModule(code, sourceMap, sourcePath);
  } else {
    const outputPath = `${sourcePath}.vexa-run-${runtimePid()}-${Date.now()}.mjs`;
    try {
      await vfs().writeFile(outputPath, `${code}\n//# sourceURL=${sourcePath}`);
      await runProcessCommand("deno", ["run", "-A", outputPath]);
    } finally {
      try {
        await vfs().unlink(outputPath);
      } catch {
        // The temporary output is best-effort cleanup after the runtime exits.
      }
    }
  }

  if (warnings.length > 0) {
    for (const warning of warnings) {
      console.warn(`warning: ${warning}`);
    }
  }
}

async function printTokens(input: string): Promise<void> {
  const sourcePath = resolve(process.cwd(), input);
  const source = await vfs().readFile(sourcePath);
  console.log(JSON.stringify(await tokenizeForCli(source), null, 2));
}

async function printAst(input: string): Promise<void> {
  const sourcePath = resolve(process.cwd(), input);
  const source = await vfs().readFile(sourcePath);
  console.log(JSON.stringify(await astForCli(source), null, 2));
}

function expandPackedRunArgument(argv: string[]): string[] {
  const packedCommand = argv[2];
  if (!packedCommand || !packedCommand.includes(" ")) {
    return argv;
  }
  const commandParts = packedCommand.trim().split(/\s+/);
  if (commandParts[0] !== "run") {
    return argv;
  }
  return [argv[0]!, argv[1]!, ...commandParts, ...argv.slice(3)];
}

function createProgram(): Command {
  const program = new Command();
  program.name(LANGUAGE_CLI_BIN);
  program.description(`VexaScript compiler CLI - ${COMPILER_VERSION} - Soywiz Software 2026`);
  program.version(COMPILER_VERSION);

  const lspCommand = program.command("lsp");
  lspCommand.description("Start the language server");
  lspCommand.allowUnknownOption(true);
  lspCommand.action0(async (): Promise<void> => {
      const lspArgv = ensureLspTransportArg(process.argv);
      const originalArgv = process.argv;
      process.argv = lspArgv;
      try {
        await runLanguageServer();
      } finally {
        process.argv = originalArgv;
      }
  });

  const mcpCommand = program.command("mcp");
  mcpCommand.description("Start the VexaScript MCP codebase navigation server");
  mcpCommand.option("--root <dir>", "Workspace root used to resolve relative file paths and scan symbols", process.cwd());
  mcpCommand.actionOptions(async (opts: { root?: string }): Promise<void> => {
    await startMcpServer({ cwd: resolve(process.cwd(), opts.root ?? ".") });
  });

  const syntaxCommand = program.command("syntax");
  syntaxCommand.description("Print embedded VexaScript syntax definitions for editor integrations");
  syntaxCommand.option("--target <name>", `Syntax target: ${SYNTAX_TARGETS.join("|")}`);
  syntaxCommand.option("--monaco", "Print Monaco-ready bundle source");
  syntaxCommand.option("--monaco-language", "Print Monaco Monarch language JSON");
  syntaxCommand.option("--monaco-configuration", "Print Monaco language-configuration JSON");
  syntaxCommand.option("--vscode", "Print VS Code/TextMate grammar JSON");
  syntaxCommand.option("--vscode-grammar", "Print VS Code/TextMate grammar JSON");
  syntaxCommand.option("--vscode-configuration", "Print VS Code language-configuration JSON");
  syntaxCommand.option("--codemirror", "Print CodeMirror legacy mode source");
  syntaxCommand.option("--textmate", "Print TextMate grammar JSON");
  syntaxCommand.actionOptions(async (opts: {
      target?: string;
      monaco?: boolean;
      monacoLanguage?: boolean;
      monacoConfiguration?: boolean;
      vscode?: boolean;
      vscodeGrammar?: boolean;
      vscodeConfiguration?: boolean;
      codemirror?: boolean;
      textmate?: boolean;
  }): Promise<void> => {
    await printSyntax(opts);
  });

  const initCommand = program.command("init");
  initCommand.description("Create a VexaScript project with a sample and a test");
  initCommand.argument("[dir]", "Project directory", ".");
  initCommand.actionStrings(initializeProject);

  const resolveBuildOptions = (opts: { target?: string; jsxFactory?: string; jsxFragmentFactory?: string }): BuildOptions =>
    new BuildOptions(
      opts.target === "conservative" ? "conservative" : "optimized",
      new JsxOptions(opts.jsxFactory ?? "", opts.jsxFragmentFactory ?? "")
    );
  const buildCommand = program.command("build");
  buildCommand.description("Compile a VexaScript file to JavaScript");
  buildCommand.argument("[input]", "Input file or project directory; defaults to the configured entrypoint", "");
  buildCommand.option("-o, --out <path>", "Output file for file builds, or output directory for project builds");
  buildCommand.option("--target <mode>", "Transpile target mode: conservative|optimized", "optimized");
  buildCommand.option("--jsx-factory <factory>", "Callee used for embedded XML/JSX elements (default: React.createElement)");
  buildCommand.option("--jsx-fragment-factory <factory>", "Expression used for JSX fragments (default: React.Fragment)");
  buildCommand.option("--bundle", "Bundle the entry and all referenced VexaScript, TypeScript, JavaScript, and node_modules packages as ESM");
  buildCommand.option("--declaration", "Emit TypeScript declarations and public ES module exports for a checked .vx file");
  buildCommand.option("--transpile-only", "Emit TypeScript without failing on VexaScript semantic diagnostics");
  buildCommand.option("--source-map", "Emit a source map with the original .vx sources for bundles");
  buildCommand.option("--platform <platform>", "Bundle platform: browser|node", "browser");
  buildCommand.actionInput(async (input: string, opts: { out?: string; target?: string; jsxFactory?: string; jsxFragmentFactory?: string; bundle?: boolean; declaration?: boolean; transpileOnly?: boolean; sourceMap?: boolean; platform?: string }): Promise<void> => {
      const buildOptions = resolveBuildOptions(opts);
      const target = buildOptions.target;
      const jsxOptions = buildOptions.jsxOptions;
      input = input || await resolveProjectEntrypoint(".");
      const inputPath = resolve(process.cwd(), input);
      const inputStats = await vfs().stat(inputPath).catch((_error) => null);
      if (opts.declaration && (inputStats?.isDirectory || opts.bundle || opts.transpileOnly ||
          !inputPath.endsWith(".vx") || opts.out && !/\.m?js$/.test(opts.out))) {
        throw new Error("--declaration requires a checked, unbundled .vx file and a .js or .mjs output");
      }
      if (inputStats?.isDirectory) {
        await buildDirectory(input, opts.out, target, jsxOptions, opts.sourceMap);
        return;
      }
      if (opts.bundle === true) {
        if (opts.platform !== "browser" && opts.platform !== "node") {
          throw new Error(`Unsupported bundle platform "${opts.platform}". Supported platforms: browser, node`);
        }
        await bundleFile(input, opts.out, target, jsxOptions, opts.transpileOnly !== true, opts.platform, opts.sourceMap);
        return;
      }
      await buildFile(input, opts.out, target, jsxOptions, opts.transpileOnly !== true, opts.declaration === true);
  });

  const bundleCommand = program.command("bundle");
  bundleCommand.description("Bundle a VexaScript entry file, or build a configured project directory");
  bundleCommand.argument("[input]", "Input file or project directory; defaults to the configured entrypoint", "");
  bundleCommand.option("-o, --out <path>", "Output file for file builds, or output directory for project builds");
  bundleCommand.option("--target <mode>", "Transpile target mode: conservative|optimized", "optimized");
  bundleCommand.option("--jsx-factory <factory>", "Callee used for embedded XML/JSX elements (default: React.createElement)");
  bundleCommand.option("--jsx-fragment-factory <factory>", "Expression used for JSX fragments (default: React.Fragment)");
  bundleCommand.option("--transpile-only", "Emit TypeScript without failing on VexaScript semantic diagnostics");
  bundleCommand.option("--source-map", "Emit a source map with the original .vx sources for bundles");
  bundleCommand.option("--platform <platform>", "Bundle platform: browser|node", "browser");
  bundleCommand.actionInput(async (input: string, opts: { out?: string; target?: string; jsxFactory?: string; jsxFragmentFactory?: string; transpileOnly?: boolean; sourceMap?: boolean; platform?: string }): Promise<void> => {
      const buildOptions = resolveBuildOptions(opts);
      const target = buildOptions.target;
      const jsxOptions = buildOptions.jsxOptions;
      input = input || await resolveProjectEntrypoint(".");
      const inputPath = resolve(process.cwd(), input);
      const inputStats = await vfs().stat(inputPath).catch((_error) => null);
      if (inputStats?.isDirectory) {
        await buildDirectory(input, opts.out, target, jsxOptions, opts.sourceMap);
        return;
      }
      if (opts.platform !== "browser" && opts.platform !== "node") {
        throw new Error(`Unsupported bundle platform "${opts.platform}". Supported platforms: browser, node`);
      }
      await bundleFile(input, opts.out, target, jsxOptions, opts.transpileOnly !== true, opts.platform, opts.sourceMap);
  });

  const serveCommand = program.command("serve");
  serveCommand.description("Serve a static folder, inject the bundle into HTML, and live-reload on bundle changes");
  serveCommand.argument("[dir]", "Folder to serve", ".");
  serveCommand.option("--bundle <input>", "Bundle entry VexaScript file");
  serveCommand.option("--open", "Open the served site in the default browser");
  serveCommand.option("--port <number>", "HTTP port", "8080");
  serveCommand.option("--target <mode>", "Transpile target mode: conservative|optimized", "optimized");
  serveCommand.option("--jsx-factory <factory>", "Callee used for embedded XML/JSX elements (default: React.createElement)");
  serveCommand.option("--jsx-fragment-factory <factory>", "Expression used for JSX fragments (default: React.Fragment)");
  serveCommand.option("--no-type-check", "Skip semantic type checking while serving");
  serveCommand.actionInput(async (
      dir: string,
      opts: { bundle?: string; open?: boolean; port?: string; target?: string; jsxFactory?: string; jsxFragmentFactory?: string; noTypeCheck?: boolean }
    ): Promise<void> => {
      const buildOptions = resolveBuildOptions(opts);
      const target = buildOptions.target;
      const jsxOptions = buildOptions.jsxOptions;
      const rootDir = dir;
      const bundleInput = await resolveServeBundleInput(rootDir, opts.bundle);
      const portNumber = parseInt(opts.port ?? "8080", 10);
      const port = await startServe({
        rootDir,
        bundleInput,
        port: portNumber,
        target,
        typeCheck: opts.noTypeCheck !== true,
        ...jsxOptions,
        onDiagnosticError: (result: { errors: string[]; diagnostics?: TranspileDiagnostic[] }, file: string) =>
          printDiagnostics(result.errors, result.diagnostics, file)
      });
      if (opts.open === true) {
        const url = `http://localhost:${port}`;
        try {
          await openUrlInDefaultBrowser(url);
        } catch (error) {
          const message = String(error);
          console.warn(`Unable to open ${url} in the default browser: ${message}`);
        }
      }
  });

  const runCommand = program.command("run");
  runCommand.description("Transpile and run a VexaScript file with Node.js or Deno");
  runCommand.argument("<input>", "Input file");
  runCommand.option("--target <mode>", "Transpile target mode: conservative|optimized", "conservative");
  runCommand.option("-deno, --deno", "Run with Deno and grant all permissions (-A)");
  runCommand.actionInput(async (input: string, opts: { target?: string; deno?: boolean }): Promise<void> => {
    const target: TranspileTarget = opts.target === "conservative" ? "conservative" : "optimized";
    await runFile(input, target, opts.deno === true ? "deno" : "node");
  });

  const testCommand = program.command("test");
  testCommand.description(`Run .test${LANGUAGE_FILE_EXTENSION} files and forward Node test flags such as --test-reporter dot`);
  testCommand.allowUnknownOption(true);
  testCommand.option("--compile-out <path>", "Compile one test to a debuggable .mjs file without running it");
  testCommand.argument("[paths...]", "Test files or directories", []);
  testCommand.actionStrings(async (args: string[], opts): Promise<void> => {
    const { runTests } = await import("./testRunner");
    await runTests(args, compileTestSource, opts["compileOut"]);
  });

  const tokensCommand = program.command("tokens");
  tokensCommand.description("Show file tokens");
  tokensCommand.argument("<input>", "Input file");
  tokensCommand.actionString(async (input: string): Promise<void> => {
    await printTokens(input);
  });

  const astCommand = program.command("ast");
  astCommand.description("Show simplified AST");
  astCommand.argument("<input>", "Input file");
  astCommand.actionString(async (input: string): Promise<void> => {
    await printAst(input);
  });

  const formatCommand = program.command("format");
  formatCommand.description("Format a VexaScript file");
  formatCommand.argument("<input>", "Input file");
  formatCommand.option("-w, --write", "Deprecated: formatting now always overwrites the input file");
  formatCommand.option("-o, --out <file>", "Output file");
  formatCommand.actionInput(async (input: string, opts: { write?: boolean; out?: string }): Promise<void> => {
    await formatFile(input, opts);
  });

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  const expandedArgv = expandPackedRunArgument(argv);
  if (expandedArgv !== argv) {
    await runCli(expandedArgv);
    return;
  }

  if (argv[2] === LANGUAGE_CLI_BIN) {
    await runCli([argv[0]!, argv[1]!, ...argv.slice(3)]);
    return;
  }

  if (argv.length <= 2) {
    createProgram().outputHelp();
    return;
  }

  if (argv.includes("--language-server") || argv.includes("--lsp")) {
    const lspArgv = ensureLspTransportArg(argv);
    const originalArgv = process.argv;
    process.argv = lspArgv;
    try {
      await runLanguageServer();
    } finally {
      process.argv = originalArgv;
    }
    return;
  }

  const knownCommands = new Set(["init", "build", "cpp", "bundle", "serve", "run", "test", "tokens", "ast", "format", "syntax", "lsp", "mcp"]);
  const firstArg = argv[2];
  if (firstArg !== undefined && !firstArg.startsWith("-") && !knownCommands.has(firstArg)) {
    const looksLikeFile = firstArg.includes("/") || firstArg.includes(".");
    const existsOnDisk = await vfs().stat(resolve(process.cwd(), firstArg)).then((_stat) => true).catch((_error) => false);
    if (looksLikeFile || existsOnDisk) {
      await createProgram().parseAsync([argv[0]!, argv[1]!, "run", ...argv.slice(2)]);
      return;
    }
  }

  await createProgram().parseAsync(argv);
}

async function main(): Promise<void> {
  await runCli(process.argv);
}

async function isDirectExecution(): Promise<boolean> {
  if (isBootstrappedCliExecution()) {
    return false;
  }
  return await isDirectModuleExecution();
}

async function runDirectExecution(): Promise<void> {
  try {
    if (await isDirectExecution()) {
      await main();
    }
  } catch (error) {
    if (!(error instanceof DiagnosticError)) {
      const errorValue: any = error;
      const message: string = String(errorValue?.message ?? errorValue);
      console.error(message);
    }
    await exitAfterStdio(1);
  }
  const exitCode: number = typeof process.exitCode === "number" ? process.exitCode : 0;
  if (exitCode !== 0) {
    await exitAfterStdio(exitCode);
  }
}

runAsyncMain(runDirectExecution());
