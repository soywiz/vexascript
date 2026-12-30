import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { expect } from "compiler/test/expect";
import { fileExists } from "compiler/utils/fs";

// Core compilation must not eagerly load editor providers or LSP transports.
const EDITOR_IMPORT_PATTERN = /from\s+["'](?:compiler\/|(?:\.\.\/)+|\.\/)(?:lsp|editor)\//;
const STATIC_IMPORT_SPECIFIER_PATTERN = /^\s*(?:import|export)\s+(?:type\s+)?(?:[^"'`]*?\s+from\s+)?["'`]([^"'`]+)["'`]\s*;?/gm;
const DYNAMIC_IMPORT_SPECIFIER_PATTERN = /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
const FORBIDDEN_COMPILER_IMPORT_ROOTS = ["cli", "website", "plugins", "samples", "docs"];

function isBareSpecifier(specifier: string): boolean {
  return !specifier.startsWith(".") && !specifier.startsWith("/");
}

function isForbiddenBareSpecifier(specifier: string): boolean {
  return FORBIDDEN_COMPILER_IMPORT_ROOTS.some((root) => specifier === root || specifier.startsWith(`${root}/`));
}

function resolveRelativeImport(filePath: string, specifier: string): string {
  return resolve(filePath, "..", specifier);
}

function isInsideDirectory(rootDir: string, targetPath: string): boolean {
  const relativePath = relative(rootDir, targetPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !relativePath.startsWith("../"));
}

function isRelativeImportInsideCompiler(filePath: string, specifier: string): boolean {
  const resolvedTarget = resolveRelativeImport(filePath, specifier);
  const compilerRoot = resolve(process.cwd(), "vexa-ts/compiler");
  return isInsideDirectory(compilerRoot, resolvedTarget);
}

function resolvesIntoForbiddenAppFolder(filePath: string, specifier: string): boolean {
  const resolvedTarget = resolveRelativeImport(filePath, specifier);
  return FORBIDDEN_COMPILER_IMPORT_ROOTS.some((root) =>
    isInsideDirectory(resolve(process.cwd(), root === "cli" ? "vexa-ts/cli" : root), resolvedTarget)
  );
}

function shouldCheckCompilerFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return !normalized.endsWith(".test.ts") && !normalized.includes("vexa-ts/compiler/test/");
}

function collectImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(STATIC_IMPORT_SPECIFIER_PATTERN)) {
    const specifier = match[1];
    if (!specifier) {
      continue;
    }
    specifiers.push(specifier);
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_SPECIFIER_PATTERN)) {
    const specifier = match[1];
    if (!specifier) {
      continue;
    }
    specifiers.push(specifier);
  }
  return specifiers;
}

function collectForbiddenCompilerImports(filePath: string, source: string): string[] {
  const invalidSpecifiers: string[] = [];
  for (const specifier of collectImportSpecifiers(source)) {
    if (isBareSpecifier(specifier)) {
      if (isForbiddenBareSpecifier(specifier)) {
        invalidSpecifiers.push(specifier);
      }
      continue;
    }
    if (specifier.startsWith("/")) {
      invalidSpecifiers.push(specifier);
      continue;
    }
    if (isRelativeImportInsideCompiler(filePath, specifier)) {
      continue;
    }
    if (resolvesIntoForbiddenAppFolder(filePath, specifier)) {
      invalidSpecifiers.push(specifier);
    }
  }
  return invalidSpecifiers;
}

async function collectSourceFiles(directory: string): Promise<string[]> {
  const filePaths: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      filePaths.push(...await collectSourceFiles(entryPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      filePaths.push(entryPath);
    }
  }
  return filePaths;
}

describe("layering", () => {
  it("keeps the TypeScript and Go source directories aligned", async () => {
    async function sourceDirectories(root: string, directory = ""): Promise<string[]> {
      const directories: string[] = [];
      for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "dist" || entry.name === "node_modules") continue;
        const path = join(directory, entry.name);
        directories.push(path, ...await sourceDirectories(root, path));
      }
      return directories.sort();
    }

    expect(await sourceDirectories("vexa-go")).toEqual(await sourceDirectories("vexa-ts"));
  });

  it("exposes the same compiler and server entry points in both source trees", async () => {
    const entryPoints = [
      "cli/cli", "cli/devserver/server", "cli/mcp/server", "cli/mcp/workspaceEdit",
      "compiler/parse", "compiler/compile", "compiler/syntax/highlighting", "compiler/syntax/syntaxTargets",
      "compiler/lexer/tokenizer", "compiler/syntax/ast", "compiler/syntax/parser",
      "compiler/analysis/Analysis", "compiler/analysis/Binder", "compiler/analysis/TypeChecker",
      "compiler/formatting/formatter", "compiler/modulegraph/moduleGraph", "compiler/project/project",
      "compiler/runtime/jsemit/emitter", "compiler/runtime/jsmodule/commonJsEmitter",
      "compiler/runtime/jsemit/lowering", "compiler/runtime/jsemit/comprehension",
      "compiler/editor/analysisSession", "compiler/editor/completion", "compiler/editor/navigation",
      "compiler/editor/codeActionsAggregate", "compiler/editor/codeActions", "compiler/editor/diagnostics",
      "compiler/editor/typeReferences", "compiler/lsp/server", "compiler/lsp/serverCore"
    ];
    for (const stem of entryPoints) {
      for (const backend of ["ts", "go"]) {
        const path = `vexa-${backend}/${stem}.${backend}`;
        expect(await fileExists(path), path).toBe(true);
      }
    }
  });

  it("pairs the shared analysis modules across backends", async () => {
    // Shrink these lists as the remaining responsibilities move into paired modules.
    const tsOnly = new Set(["types", "issueCodes", "declarationIndex", "projectIndex"]);
    const goOnly = new Set([
      "arithmetic", "callableBodies", "classInstances", "domMembers", "exportComparison", "extensions",
      "functionValues", "invocationSignatures", "literalCompletions", "matchFlow", "memberCompletion",
      "primitiveMembers", "recordAssignments", "runtime", "runtimeMembers", "typeNavigation",
      "typeShapes", "unusedImports"
    ]);
    const ts = await modules("ts", "analysis");
    const go = await modules("go", "analysis");
    expect(ts.filter(name => !tsOnly.has(name))).toEqual(go.filter(name => !goOnly.has(name)));
  });

  it("pairs the shared editor modules across backends", async () => {
    const tsOnly = new Set([
      "ambientDisplay", "assignVariableFixes", "classResolverMemberShapes", "classResolverTypeNames",
      "completionContext", "crossFileAmbientNavigation", "crossFileImplicitReceiver",
      "crossFileMemberDefinitionSources", "crossFileTypeDiagnostics", "crossFileTypeResolution",
      "declarationResolver", "deprecatedDiagnostics", "diagnosticCodes", "importedDeclarations",
      "importedMemberCompletion", "memberCompletionAnalyzedReceiver", "memberCompletionBindingTypes",
      "memberCompletionObjectMembers", "memberCompletionPathTypes", "memberCompletionTargetPaths",
      "memberCompletionTypeMembers", "memberCompletionTypeNames", "memberDiagnostics",
      "nodeModulesTypings"
    ]);
    const goOnly = new Set([
      "abstractActions", "runtimeNavigation"
    ]);
    const ts = await modules("ts", "editor");
    const go = await modules("go", "editor");
    expect(ts.filter(name => !tsOnly.has(name))).toEqual(go.filter(name => !goOnly.has(name)));
  });

  async function modules(backend: string, directory: string, transport?: string) {
    return (await readdir(`vexa-${backend}/compiler/${directory}`))
      .filter(name => name.endsWith("." + backend) && !name.endsWith(".test.ts") && !name.endsWith("_test.go"))
      .filter(name => name !== transport)
      .map(name => name.slice(0, -backend.length - 1))
      .sort();
  }

  it("pairs every lexer module across backends", async () => {
    expect(await modules("ts", "lexer")).toEqual(await modules("go", "lexer"));
  });

  it("pairs every syntax module across backends", async () => {
    expect(await modules("ts", "syntax")).toEqual(await modules("go", "syntax"));
  });

  it("pairs every JavaScript emission module across backends", async () => {
    expect(await modules("ts", "runtime/jsemit")).toEqual(await modules("go", "runtime/jsemit"));
  });

  it("pairs every module graph module across backends", async () => {
    expect(await modules("ts", "modulegraph")).toEqual(await modules("go", "modulegraph"));
  });

  it("pairs every shared LSP module across backends", async () => {
    // The browser worker uses the language-server library for framing.
    // The native stdio server implements framing itself.
    expect(await modules("ts", "lsp", "server-browser.ts")).toEqual(await modules("go", "lsp", "framing.go"));
  });

  it("keeps core compiler layers free of static editor and LSP imports", async () => {
    const violations: string[] = [];

    for (const filePath of await collectSourceFiles("vexa-ts/compiler")) {
      if (!shouldCheckCompilerFile(filePath) || /[\\/](editor|lsp)[\\/]/.test(filePath)) continue;
      const source = await readFile(filePath, "utf8");
      if (EDITOR_IMPORT_PATTERN.test(source)) {
        violations.push(filePath);
      }
    }

    expect(
      violations,
      `Unexpected static editor or LSP imports in ${violations.join(", ")}`
    ).toEqual([]);
  });

  it("keeps compiler source imports inside compiler or external packages", async () => {
    const violations: string[] = [];
    for (const filePath of await collectSourceFiles("vexa-ts/compiler")) {
      if (!shouldCheckCompilerFile(filePath)) {
        continue;
      }
      const source = await readFile(filePath, "utf8");
      for (const specifier of collectForbiddenCompilerImports(filePath, source)) {
        violations.push(`${filePath} -> ${specifier}`);
      }
    }

    expect(
      violations,
      `Compiler source files must not import sibling app folders such as cli/: ${violations.join(", ")}`
    ).toEqual([]);
  });

  it("keeps non-test compiler source free of node:* imports", async () => {
    const violations: string[] = [];
    for (const filePath of await collectSourceFiles("vexa-ts/compiler")) {
      if (!shouldCheckCompilerFile(filePath)) {
        continue;
      }
      const source = await readFile(filePath, "utf8");
      const nodeSpecifiers = collectImportSpecifiers(source).filter((specifier) => specifier.startsWith("node:"));
      if (nodeSpecifiers.length > 0) {
        violations.push(`${filePath} -> ${nodeSpecifiers.join(", ")}`);
      }
    }

    expect(
      violations,
      `Non-test compiler source files must not import node:* modules: ${violations.join(", ")}`
    ).toEqual([]);
  });
});
