import TEST_FLAGS_WITH_VALUES from "./test-flags.txt?text";
import { inlineSourceMap, runCommandCapture } from "./io";
import { vfs } from "../compiler/vfs";
import { readdir, stat } from "node:fs/promises";
import { ImportStatement } from "../compiler/syntax/ast";
import type { TranspileResult } from "../compiler/runtime/transpile";
import { LANGUAGE_FILE_EXTENSION } from "../compiler/language";
import { parseSource } from "../compiler/parse";
import { resolve } from "../compiler/utils/path";

const testFlagsWithValues = new Set(TEST_FLAGS_WITH_VALUES.trim().split(/\s+/));
const IGNORED_TEST_DIRECTORIES = new Set([".git", "dist", "node_modules"]);
const TEST_FILE_SUFFIX = `.test${LANGUAGE_FILE_EXTENSION}`;

export function testRuntimeImports(source: string): string {
  const importedNames = new Set<string>();
  for (const statement of parseSource(source, {}).ast?.body ?? []) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    if (statement.defaultImport) {
      importedNames.add(statement.defaultImport.name);
    }
    if (statement.namespaceImport) {
      importedNames.add(statement.namespaceImport.name);
    }
    for (const specifier of statement.specifiers) {
      importedNames.add((specifier.local ?? specifier.imported).name);
    }
  }

  return [
    importedNames.has("test") ? null : 'import test from "node:test";',
    importedNames.has("assert") ? null : 'import assert from "node:assert/strict";'
  ].filter((line): line is string => line !== null).join("\n");
}

function splitTestArguments(args: string[]): { roots: string[]; flags: string[] } {
  const roots: string[] = [];
  const flags: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      roots.push(arg);
      continue;
    }
    flags.push(arg);
    if (testFlagsWithValues.has(arg) && index + 1 < args.length) {
      flags.push(args[++index]!);
    }
  }
  return { roots, flags };
}

export async function discoverTests(roots: string[]): Promise<string[]> {
  const files = new Set<string>();
  for (const root of roots.length > 0 ? roots : ["."]) {
    const path = resolve(process.cwd(), root);
    const info = await stat(path);
    if (info.isDirectory()) {
      for (const file of await discoverDirectoryTests(path)) files.add(file);
    } else if (info.isFile() && path.endsWith(TEST_FILE_SUFFIX)) {
      files.add(path);
    }
  }
  return [...files].sort();
}

async function discoverDirectoryTests(resolvedPath: string): Promise<string[]> {
  const entries = await readdir(resolvedPath, { withFileTypes: true });
  const discovered: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_TEST_DIRECTORIES.has(entry.name)) {
      continue;
    }
    const entryPath = resolve(resolvedPath, entry.name);
    if (entry.isDirectory()) {
      discovered.push(...await discoverDirectoryTests(entryPath));
    } else if (entry.isFile() && entry.name.endsWith(TEST_FILE_SUFFIX)) {
      discovered.push(entryPath);
    }
  }
  return discovered;
}

export async function runTests(
  args: string[],
  compile: (source: string, testFile: string, outputFile: string) => Promise<TranspileResult>,
  compileOut?: string
): Promise<void> {
  const { roots, flags } = splitTestArguments(args);
  if (compileOut !== undefined && (roots.length !== 1 || !roots[0]?.endsWith(TEST_FILE_SUFFIX) ||
      flags.length > 0 || !compileOut.endsWith(".mjs"))) {
    throw new Error("--compile-out requires one .test.vx file, a .mjs output and no Node options");
  }
  const testFiles = await discoverTests(roots);
  if (testFiles.length === 0) {
    throw new Error("No .test.vx files found");
  }

  const outputFiles: string[] = [];
  try {
    for (const [index, testFile] of testFiles.entries()) {
      const outputFile = compileOut ? resolve(compileOut) : `${testFile}.vexa-test-${process.pid}-${index}.mjs`;
      if (!compileOut) outputFiles.push(outputFile);
      const source = await vfs().readFile(testFile);
      const { code, sourceMap } = await compile(source, testFile, outputFile);
      // ESM imports are hoisted. Append them so generated line offsets stay intact.
      const imports = testRuntimeImports(source);
      await vfs().writeFile(outputFile, `${code}\n${imports}${inlineSourceMap(sourceMap)}`);
    }
    if (compileOut) return;

    const nodeEnvironment = { ...process.env };
    delete nodeEnvironment["NODE_TEST_CONTEXT"];
    const result = await runCommandCapture("node", ["--enable-source-maps", "--test", ...flags, ...outputFiles], {
      cwd: process.cwd(),
      env: nodeEnvironment
    });
    if (result.stdout.trim().length > 0) console.log(result.stdout.trimEnd());
    if (result.stderr.trim().length > 0) console.error(result.stderr.trimEnd());
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || `Node test runner exited with code ${result.code}`);
    }
    console.log(`${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} passed`);
  } finally {
    await Promise.all(outputFiles.map((outputFile) => vfs().unlink(outputFile).catch(() => undefined)));
  }
}
