import { readFile } from "./expect";

const fixtures = new URL("../../../testFixtures/parity/", import.meta.url);

export function readParitySource(path: string): Promise<string> {
  return readFile(new URL(path, fixtures), "utf8");
}

export async function readLspFixtureDocument(fixture: string, name: string, version = 1): Promise<string> {
  const transcript = await readFile(new URL(fixture, fixtures), "utf8");
  for (const line of transcript.trim().split("\n")) {
    const { method, params } = JSON.parse(line) as {
      method: string;
      params?: { textDocument?: { uri: string; text?: string; version?: number }; contentChanges?: [{ text: string; range?: unknown }] };
    };
    const document = params?.textDocument;
    if (!document?.uri.endsWith("/" + name) || document.version !== version) continue;
    if (method === "textDocument/didOpen" && document.text !== undefined) {
      return document.text;
    }
    const change = params?.contentChanges?.[0];
    if (method === "textDocument/didChange" && change && !change.range) {
      return change.text;
    }
  }
  throw new Error(`Missing document '${name}' in LSP fixture '${fixture}'`);
}
