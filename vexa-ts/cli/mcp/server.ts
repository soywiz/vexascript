import type { JsonRpcRequest } from "../../compiler/utils/jsonrpc/message";
import toolDefinitions from "./mcp-tools.json";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { applyWorkspaceEdit } from "./workspaceEdit";
import { createAnalysisSession, type AnalysisSession } from "../../compiler/editor/analysisSession";
import { collectAllImportedDeclarations } from "../../compiler/editor/importedDeclarations";
import { createDefinitionLocation, createHover } from "../../compiler/editor/navigation";
import { pathToUri } from "../../compiler/editor/importFixes";
import { resolveDefinitionAcrossFiles, resolveReferencesAcrossFiles, resolveRenameAcrossFiles } from "../../compiler/editor/crossFileNavigation";
import { createSignatureHelp } from "../../compiler/editor/signatureHelp";
import { createDocumentSymbols, createWorkspaceSymbols } from "../../compiler/editor/symbols";
import { COMPILER_VERSION } from "../../compiler/compilerVersion";
import { dirname, resolve } from "../../compiler/utils/path";
import { vfs } from "../../compiler/vfs";

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

type ToolArguments = Record<string, unknown>;

const TOOL_DEFINITIONS: ToolDefinition[] = toolDefinitions;

function asObject(value: unknown): ToolArguments {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as ToolArguments : {};
}

function requiredString(args: ToolArguments, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected string argument "${name}"`);
  }
  return value;
}

function optionalString(args: ToolArguments, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function requiredNumber(args: ToolArguments, name: string): number {
  const value = args[name];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`Expected non-negative integer argument "${name}"`);
  }
  return value;
}

function optionalBoolean(args: ToolArguments, name: string, fallback: boolean): boolean {
  const value = args[name];
  return typeof value === "boolean" ? value : fallback;
}

function textResult(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

function rootFromArgs(args: ToolArguments, cwd: string): string {
  return resolve(cwd, optionalString(args, "root") ?? ".");
}

function fileFromArgs(args: ToolArguments, cwd: string): string {
  return resolve(cwd, requiredString(args, "file"));
}

// MCP has no open-document change notifications. Reuse sessions only within
// one tool call, including its recursive imports.
function createSessionResolver(sourceRoots: string[]) {
  const sessionCache = new Map<string, Promise<AnalysisSession>>();
  async function sessionForFile(filePath: string): Promise<AnalysisSession> {
    const resolvedPath = resolve(filePath);
    const cached = sessionCache.get(resolvedPath);
    if (cached) {
      return cached;
    }

    const promise = (async () => {
      const source = await vfs().readFile(resolvedPath);
      const baseSession = createAnalysisSession(source);
      if (!baseSession.ast) {
        return baseSession;
      }
      const uri = pathToUri(resolvedPath);
      const context = {
        uri,
        sourceRoots,
        getSessionForFilePath: sessionForFile
      };
      const { externalDeclarations, importedSymbols } = await collectAllImportedDeclarations(baseSession.ast, context);
      return externalDeclarations.length > 0 || importedSymbols.size > 0
        ? createAnalysisSession(source, { externalDeclarations, importedSymbols })
        : baseSession;
    })();
    sessionCache.set(resolvedPath, promise);
    return promise;
  }
  return sessionForFile;
}

export class VexaMcpCodebaseServer {
  constructor(private readonly cwd: string = process.cwd()) {}

  tools(): ToolDefinition[] {
    return TOOL_DEFINITIONS;
  }

  private async navigationContext(args: ToolArguments) {
    const filePath = fileFromArgs(args, this.cwd);
    const root = rootFromArgs(args, this.cwd);
    const sourceRoots = [root];
    const getSessionForFilePath = createSessionResolver(sourceRoots);
    const session = await getSessionForFilePath(filePath);
    return {
      uri: pathToUri(filePath),
      line: requiredNumber(args, "line"),
      character: requiredNumber(args, "character"),
      session,
      sourceRoots,
      getSessionForFilePath
    };
  }

  async callTool(name: string, rawArguments: unknown): Promise<{ content: Array<{ type: "text"; text: string }> }> {
    const args = asObject(rawArguments);
    switch (name) {
      case "vexa_workspace_symbols":
        return textResult(await createWorkspaceSymbols({
          sourceRoots: [rootFromArgs(args, this.cwd)],
          query: optionalString(args, "query") ?? ""
        }));
      case "vexa_document_symbols": {
        const file = fileFromArgs(args, this.cwd);
        const session = await createSessionResolver([dirname(file)])(file);
        return textResult(session.ast ? createDocumentSymbols(session.ast) : []);
      }
      case "vexa_hover": {
        const context = await this.navigationContext(args);
        const localHover = context.session.analysis && context.session.ast
          ? createHover(context.session.analysis, context.line, context.character, context.session.ast)
          : null;
        return textResult(localHover);
      }
      case "vexa_definition": {
        const context = await this.navigationContext(args);
        const crossFile = await resolveDefinitionAcrossFiles(context);
        const local = !crossFile && context.session.analysis && context.session.ast
          ? createDefinitionLocation(context.session.analysis, context.uri, context.line, context.character, context.session.ast)
          : null;
        return textResult(crossFile ?? local);
      }
      case "vexa_references": {
        const context = await this.navigationContext(args);
        return textResult(await resolveReferencesAcrossFiles(context, optionalBoolean(args, "includeDeclaration", true)));
      }
      case "vexa_signature_help": {
        const context = await this.navigationContext(args);
        const help = context.session.ast && context.session.analysis
          ? await createSignatureHelp(context.session.ast, context.session.analysis, context.line, context.character, context)
          : null;
        return textResult(help);
      }
      case "vexa_rename": {
        const context = await this.navigationContext(args);
        const edit = await resolveRenameAcrossFiles(context, requiredString(args, "newName"));
        if (!edit || !optionalBoolean(args, "apply", false)) {
          return textResult({ edit });
        }
        const changedFiles = await applyWorkspaceEdit(edit);
        return textResult({ edit, changedFiles });
      }
      default:
        throw new Error(`Unknown MCP tool "${name}"`);
    }
  }

  async handleRequest(request: JsonRpcRequest): Promise<unknown | undefined> {
    if (request.id === undefined || request.id === null) {
      return undefined;
    }
    try {
      if (request.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id: request.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "vexa", version: COMPILER_VERSION }
          }
        };
      }
      if (request.method === "tools/list") {
        return { jsonrpc: "2.0", id: request.id, result: { tools: this.tools() } };
      }
      if (request.method === "tools/call") {
        const params = asObject(request.params);
        const name = requiredString(params, "name");
        const result = await this.callTool(name, params["arguments"]);
        return { jsonrpc: "2.0", id: request.id, result };
      }
      return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method ?? "<missing>"}` } };
    } catch (error) {
      return { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } };
    }
  }
}

export async function runMcpServer(options: { input?: Readable; output?: Writable; cwd?: string } = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const server = new VexaMcpCodebaseServer(options.cwd ?? process.cwd());
  const lines: AsyncIterable<string> = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const request = JSON.parse(trimmed) as JsonRpcRequest;
    const response = await server.handleRequest(request);
    if (response !== undefined) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}
