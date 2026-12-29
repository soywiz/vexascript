import { cp } from "node:fs/promises";
import { resolve } from "node:path";

export type ParitySetupFile = string | { source: string; destination: string };

export async function stageParityFiles(root: string, cwd: string, files: readonly ParitySetupFile[]): Promise<void> {
  for (const entry of files) {
    const { source, destination } = typeof entry === "string" ? { source: entry, destination: entry } : entry;
    await cp(resolve(root, source), resolve(cwd, destination), { recursive: true });
  }
}
