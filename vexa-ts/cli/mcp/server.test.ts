import { describe, expect, it, join, mkdtemp, readFile, tmpdir, writeFile } from "../../compiler/test/expect";
import { sourceWithCursor } from "../../compiler/test/sourceWithCursor";
import { VexaMcpCodebaseServer } from "./server";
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
