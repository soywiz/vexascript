import { parseSource } from "compiler/pipeline/parse";
import {
  ensureEcmaScriptRuntimeProgram,
  ensureVexaScriptRuntimeProgram,
} from "compiler/runtime/ecmascriptDeclarations";
import { createFileEntry, createFolderEntry, type WorkspaceEntry } from "./workspace";
import { normalizeWorkspacePath } from "./workspacePaths";

interface RuntimeUrls {
  bundledRuntimeUrl: string;
  bundledVexaRuntimeUrl: string;
  bundledDomRuntimeUrl: string;
}

const paths = ["/runtime/es2025.d.ts", "/runtime/vexascript.d.vx", "/runtime/dom.d.ts"];

export function isRuntimeDeclarationPath(path: string): boolean {
  return paths.includes(normalizeWorkspacePath(path));
}

async function loadTextAsset(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load asset: ${url}`);
  return response.text();
}

export function createEmbeddedRuntime(urls: RuntimeUrls, readText = loadTextAsset) {
  function createFiles(contents: string[]) {
    return paths.map((path, index) => createFileEntry(
      path, contents[index] ?? "// Loading runtime declarations...\n", { readOnly: true }
    ));
  }
  let files = createFiles([]);
  async function load() {
    const [runtime, vexa, dom] = await Promise.all([
      readText(urls.bundledRuntimeUrl),
      readText(urls.bundledVexaRuntimeUrl),
      readText(urls.bundledDomRuntimeUrl),
      ensureEcmaScriptRuntimeProgram(),
      ensureVexaScriptRuntimeProgram(),
    ]);
    const parsed = parseSource(dom.replace(/`[^`]*`/g, "string"), { language: "typescript" });
    const errors = [
      ...parsed.parserIssues.map(issue => issue.message),
      ...(parsed.tokenizeError ? [parsed.tokenizeError.message] : []),
      ...(parsed.fatalError ? [parsed.fatalError] : []),
    ];
    if (!parsed.ast || errors.length > 0) {
      throw new Error(`Embedded DOM declarations must parse without errors: ${errors.join("; ")}`);
    }
    files = createFiles([runtime, vexa, dom]);
    return { files, ambientDeclarations: parsed.ast.body };
  }

  let pending: ReturnType<typeof load> | undefined;
  return {
    entries: (): WorkspaceEntry[] => [createFolderEntry("/runtime", true), ...files],
    ready() {
      return pending ??= load().catch(error => {
        pending = undefined;
        throw error;
      });
    },
  };
}
