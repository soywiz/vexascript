import { transpile, type TranspileDiagnostic, type TranspileTarget } from "../compiler/runtime/transpile";
import { replaceLanguageExtension } from "../compiler/language";
import { loadProject } from "../compiler/project/project";
import { basename, resolve } from "../compiler/utils/path";
import { vfs } from "../compiler/vfs";
import { monotonicNow, roundedMilliseconds } from "../compiler/utils/time";
import {
  ambientDeclarationsForProject,
  createBundledModuleArtifacts,
  globalDeclarationsForProject,
  usesExternalTypeScriptCheck,
  vexaTypeCheckForSource
} from "./cliShared";
import { ensureRuntimeDependencies } from "./deps";
import { resolveSourceImportsForCli } from "./io";

export class JsxOptions {
  constructor(public jsxFactory: string = "", public jsxFragmentFactory: string = "") {}
}

function printDiagnostic(diag: TranspileDiagnostic, useColor: boolean): void {
  const c = useColor
    ? {
        cyan: "\x1b[36m",
        red: "\x1b[1;31m",
        gray: "\x1b[90m",
        yellow: "\x1b[33m",
        reset: "\x1b[0m"
      }
    : { cyan: "", red: "", gray: "", yellow: "", reset: "" };

  const location = `${diag.file}:${diag.line}:${diag.column}`;
  const header = `${c.cyan}${location}${c.reset} - ${c.red}error${c.reset} ${c.gray}${diag.code}${c.reset}: ${diag.message}`;
  console.error(header);

  if (diag.sourceLine) {
    const lineNum = String(diag.line);
    const underlineStart = diag.column - 1;
    const underlineLen = Math.max(1, diag.endColumn - diag.column);
    const underline = " ".repeat(lineNum.length + 1 + underlineStart) + "~".repeat(underlineLen);
    console.error(`${c.yellow}${lineNum}${c.reset} ${diag.sourceLine}`);
    console.error(`${c.red}${underline}${c.reset}`);
  }
}

export function printDiagnostics(errors: string[], diagnostics: TranspileDiagnostic[] | undefined, file: string): void {
  const useColor = false;
  if (diagnostics && diagnostics.length > 0) {
    for (const diag of diagnostics) {
      printDiagnostic(diag, useColor);
    }
  } else {
    for (const error of errors) {
      console.error(`${file}: error: ${error}`);
    }
  }
}

function formatPhaseTimings(phaseTimings: Map<string, number>): string {
  const timingParts: string[] = [];
  for (const [phase, elapsedMs] of phaseTimings) {
    timingParts.push(`${phase} ${roundedMilliseconds(elapsedMs)}ms`);
  }
  return timingParts.join(", ");
}

export async function buildFile(
  input: string,
  out?: string,
  target: TranspileTarget = "optimized",
  jsxOptions: JsxOptions = new JsxOptions(),
  typeCheck = true,
  emitDeclaration = false
): Promise<void> {
  const buildStartedAt = monotonicNow();
  const phaseTimings = new Map<string, number>();
  const sourcePath = resolve(process.cwd(), input);
  const sourceLoadStartedAt = monotonicNow();
  const source = (await vfs().readFile(sourcePath))!;
  phaseTimings.set("source-load", monotonicNow() - sourceLoadStartedAt);
  const projectLoadStartedAt = monotonicNow();
  const project = await loadProject(sourcePath);
  phaseTimings.set("project-load", monotonicNow() - projectLoadStartedAt);
  const typeCheckStartedAt = monotonicNow();
  let typeCheckElapsedMs = 0;
  const semanticValidation = (async (): Promise<boolean> => {
    try {
      return await vexaTypeCheckForSource(sourcePath, project, typeCheck);
    } finally {
      typeCheckElapsedMs = monotonicNow() - typeCheckStartedAt;
    }
  })();
  const vexaTypeCheck = usesExternalTypeScriptCheck(sourcePath, typeCheck)
    ? false
    : await semanticValidation;
  const outputPath = resolve(process.cwd(), out ?? replaceLanguageExtension(input, ".js"));
  const declarationsStartedAt = monotonicNow();
  const ambientDeclarations = await ambientDeclarationsForProject(sourcePath, project);
  const globalDeclarations = await globalDeclarationsForProject(project);
  const imported = await resolveSourceImportsForCli(
    source,
    sourcePath,
    [...ambientDeclarations, ...globalDeclarations]
  );
  phaseTimings.set("declarations", monotonicNow() - declarationsStartedAt);
  const result = transpile(source, {
    sourceFilePath: sourcePath,
    outputFilePath: outputPath,
    target,
    typeCheck: vexaTypeCheck,
    emitDeclaration,
    emitSourceMap: true,
    ambientDeclarations: [...ambientDeclarations, ...globalDeclarations],
    externalDeclarations: imported.externalDeclarations,
    importedSymbols: imported.importedSymbols,
    extensionBindings: imported.extensionBindings,
    rewriteImportExtensions: true,
    profile: (event) => phaseTimings.set(event.phase, event.elapsedMs),
    ...(project?.decorators ?? {}),
    ...(project?.jsxFactory ? { jsxFactory: project.jsxFactory } : {}),
    ...(project?.jsxFragmentFactory ? { jsxFragmentFactory: project.jsxFragmentFactory } : {}),
    ...(jsxOptions.jsxFactory ? { jsxFactory: jsxOptions.jsxFactory } : {}),
    ...(jsxOptions.jsxFragmentFactory ? { jsxFragmentFactory: jsxOptions.jsxFragmentFactory } : {})
  });
  await semanticValidation;
  if (result.errors.length > 0) {
    printDiagnostics(result.errors, result.diagnostics, sourcePath);
    throw new Error(`Compilation failed for ${sourcePath}`);
  }

  const writeStartedAt = monotonicNow();
  await writeJavaScript(outputPath, result.code, result.sourceMap);
  if (result.declaration !== undefined) {
    await vfs().writeFile(outputPath.replace(/\.(m?)js$/, ".d.$1ts"), result.declaration);
  }
  phaseTimings.set("write", monotonicNow() - writeStartedAt);
  phaseTimings.set("total", monotonicNow() - buildStartedAt);

  console.log(
    `Compiled: ${sourcePath} -> ${outputPath} ` +
    `(${formatPhaseTimings(new Map([
      ["source-load", phaseTimings.get("source-load") ?? 0],
      ["project-load", phaseTimings.get("project-load") ?? 0],
      ["declarations", phaseTimings.get("declarations") ?? 0],
      ["type-check", typeCheckElapsedMs],
      ["parse", phaseTimings.get("parse") ?? 0],
      ["analysis", phaseTimings.get("analysis") ?? 0],
      ["emit", phaseTimings.get("emit") ?? 0],
      ["write", phaseTimings.get("write") ?? 0],
      ["total", phaseTimings.get("total") ?? 0],
    ]))})`
  );
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) {
      console.warn(`warning: ${warning}`);
    }
  }
}

export async function writeJavaScript(output: string, code: string, sourceMap?: string): Promise<void> {
  if (sourceMap) {
    await vfs().writeFile(output + ".map", sourceMap);
    code += "\n//# sourceMappingURL=" + basename(output) + ".map";
  }
  await vfs().writeFile(output, code);
}

export async function bundleFile(
  input: string,
  out?: string,
  target: TranspileTarget = "optimized",
  jsxOptions: JsxOptions = new JsxOptions(),
  typeCheck = true,
  platform: "browser" | "node" = "browser",
  sourceMap = false
): Promise<void> {
  const sourcePath = resolve(process.cwd(), input);
  const project = await loadProject(sourcePath);
  await ensureRuntimeDependencies(project);

  const outputPath = resolve(process.cwd(), out ?? replaceLanguageExtension(input, ".js"));
  const result = await createBundledModuleArtifacts(sourcePath, target, project, jsxOptions, {
    typeCheck,
    ...(sourceMap ? { sourceMapOutput: outputPath } : {}),
    externalDependencyStrategy: platform === "node" ? "node-require" : "runtime-error"
  });
  if (result.errors.length > 0) {
    printDiagnostics(result.errors, result.diagnostics, sourcePath);
    throw new Error(`Compilation failed for ${sourcePath}`);
  }

  await writeJavaScript(outputPath, result.code, result.sourceMap);
  console.log(`Bundled: ${sourcePath} -> ${outputPath}`);
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) {
      console.warn(`warning: ${warning}`);
    }
  }
}
