import { readFile } from "./expect";

const fixtures = new URL("../../testFixtures/parity/", import.meta.url);

export async function readLspFixtureDocument(fixture: string, name: string): Promise<string> {
  const transcript = await readFile(new URL(fixture, fixtures), "utf8");
  for (const line of transcript.trim().split("\n")) {
    const { method, params } = JSON.parse(line) as {
      method: string;
      params?: { textDocument?: { uri: string; text?: string } };
    };
    const document = params?.textDocument;
    if (method === "textDocument/didOpen" && document?.uri.endsWith("/" + name) && document.text !== undefined) {
      return document.text;
    }
  }
  throw new Error(`Missing document '${name}' in LSP fixture '${fixture}'`);
}
