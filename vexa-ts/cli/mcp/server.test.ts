import { assert, describe, expect, it, join, mkdtemp, pathToFileURL, readFile, rm, tmpdir, writeFile } from "../../compiler/test/expect";
import { sourceWithCursor } from "../../compiler/test/sourceWithCursor";
import { VexaMcpCodebaseServer } from "./server";
import { applyWorkspaceEdit } from "./workspaceEdit";
import { COMPILER_VERSION } from "../../compiler/compilerVersion";

const mcpFixtures = new URL("../../../testFixtures/parity/", import.meta.url);

function textPayload(result: { content: Array<{ type: "text"; text: string }> }): unknown {
  return JSON.parse(result.content[0]!.text) as unknown;
}

describe("MCP codebase navigation server", () => {
  it("advertises VexaScript navigation tools through JSON-RPC", async () => {
    const server = new VexaMcpCodebaseServer();

    const response = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });

    const transcript = await readFile(new URL("mcp-project.expected", mcpFixtures), "utf8");
    expect(response).toEqual(JSON.parse(transcript.split("\n", 1)[0]!));
  });

  it("reports the compiler version from the root package.json during initialize", async () => {
    const server = new VexaMcpCodebaseServer();

    const response = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });

    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        serverInfo: {
          name: "vexa",
          version: COMPILER_VERSION
        }
      }
    });
  });

  it("explores symbols and signatures in a workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-mcp-"));
    const main = join(dir, "main.vx");
    const fixture = await readFile(new URL("mcp-project/signature.vx", mcpFixtures), "utf8");
    const { source, line, character } = sourceWithCursor(fixture.replace("add(1, 2)", "add(1, ^^^2)"));
    await writeFile(main, source, "utf8");
    const server = new VexaMcpCodebaseServer(dir);

    const symbols = textPayload(await server.callTool("vexa_workspace_symbols", { root: dir, query: "add" })) as Array<{ name: string }>;
    const signature = textPayload(await server.callTool("vexa_signature_help", {
      file: main,
      line,
      character,
      root: dir
    })) as { signatures: Array<{ label: string }>; activeParameter: number };

    expect(symbols.some((symbol) => symbol.name === "add")).toBe(true);
    expect(signature.signatures[0]?.label).toBe("add(left: int, right: int): int");
    expect(signature.activeParameter).toBe(1);
  });

  it("uses the current file when an external edit changes a symbol between requests", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-mcp-session-"));
    try {
      const file = join(dir, "rename.vx");
      const source = await readFile(new URL("mcp-project/rename.vx", mcpFixtures), "utf8");
      const server = new VexaMcpCodebaseServer(dir);
      await writeFile(file, source);
      await server.callTool("vexa_document_symbols", { file });
      const { source: edited, line, character } = sourceWithCursor(
        source.replace(/greet/g, "salutation").replace('salutation("Ada")', 'sa^^^lutation("Ada")')
      );
      await writeFile(file, edited);
      await server.callTool("vexa_rename", { file, line, character, newName: "welcome", apply: true });
      expect(await readFile(file, "utf8")).toBe(source.replace(/greet/g, "welcome"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("retries a missing file on the next request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-mcp-missing-"));
    try {
      const file = join(dir, "created.vx");
      const server = new VexaMcpCodebaseServer(dir);
      await assert.rejects(server.callTool("vexa_document_symbols", { file }), /ENOENT/);
      await writeFile(file, "val created = 42");
      const symbols = textPayload(await server.callTool("vexa_document_symbols", { file }));
      expect(symbols).toMatchObject([{ name: "created" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("orders same-line edits by UTF-16 position and rolls back a conflicting second write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-mcp-edits-"));
    try {
      const file = join(dir, "rename.vx");
      const uri = pathToFileURL(file).href;
      const alias = uri.replace("/rename.vx", "/%72ename.vx");
      const original = await readFile(new URL("mcp-project/unordered.vx", mcpFixtures), "utf8");
      const edits = [original.lastIndexOf("x"), original.indexOf("x")].map(character => ({
        range: { start: { line: 0, character }, end: { line: 0, character: character + 1 } }, newText: "value"
      }));
      await writeFile(file, original);
      await assert.rejects(applyWorkspaceEdit({ changes: { [uri]: edits, [alias]: edits } }), /changed while applying/);
      expect(await readFile(file, "utf8")).toBe(original);
      await applyWorkspaceEdit({ changes: { [uri]: edits } });
      expect(await readFile(file, "utf8")).toBe(await readFile(new URL("mcp-project/renamed-unordered.expected", mcpFixtures), "utf8"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns and applies rename edits", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-mcp-rename-"));
    const main = join(dir, "main.vx");
    const fixture = await readFile(new URL("mcp-project/rename.vx", mcpFixtures), "utf8");
    const { source, line, character } = sourceWithCursor(fixture.replace('greet("Ada")', 'gr^^^eet("Ada")'));
    await writeFile(main, source, "utf8");
    const server = new VexaMcpCodebaseServer(dir);

    const dryRun = textPayload(await server.callTool("vexa_rename", {
      file: main,
      line,
      character,
      newName: "welcome"
    })) as { edit: { changes: Record<string, unknown[]> } };
    expect(Object.values(dryRun.edit.changes).flat()).toHaveLength(2);

    const applied = textPayload(await server.callTool("vexa_rename", {
      file: main,
      line,
      character,
      newName: "welcome",
      apply: true
    })) as { changedFiles: string[] };
    const updated = await readFile(main, "utf8");

    expect(applied.changedFiles).toEqual([main]);
    expect(updated).toContain("fun welcome(name: string): string");
    expect(updated).toContain('let message = welcome("Ada")');
  });
});
