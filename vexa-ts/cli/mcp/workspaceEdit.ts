import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { WorkspaceEdit } from "vscode-languageserver/node.js";
import { uriToFilePath } from "../../compiler/editor/importFixes";

interface FileEdit {
  path: string;
  physical: string;
  original: string;
  updated: string;
  mode: number;
}

async function writeEditedFile(path: string, original: string, updated: string, mode: number): Promise<void> {
  // A directory may allow replacement even when the file itself is read-only.
  const target = await open(path, "r+");
  await target.close();
  const temporary = join(dirname(path), ".vexa-edit-" + randomUUID());
  const file = await open(temporary, "wx", mode);
  try {
    try {
      await file.writeFile(updated, "utf8");
      await file.chmod(mode);
    } finally {
      await file.close();
    }
    if (await readFile(path, "utf8") !== original) {
      throw new Error(`${path} changed while applying the rename`);
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function applyWorkspaceEdit(edit: WorkspaceEdit): Promise<string[]> {
  const files: FileEdit[] = [];
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    const path = uriToFilePath(uri);
    if (!path || edits.length === 0) continue;
    const physical = await realpath(path);
    const mode = (await stat(physical)).mode & 0o777;
    const original = await readFile(physical, "utf8");
    const document = TextDocument.create(uri, "vexa", 0, original);
    const updated = TextDocument.applyEdits(document, edits);
    files.push({ path, physical, original, updated, mode });
  }

  const saved: FileEdit[] = [];
  try {
    for (const file of files) {
      await writeEditedFile(file.physical, file.original, file.updated, file.mode);
      saved.push(file);
    }
  } catch (error) {
    const failures = [error];
    for (const file of saved.reverse()) {
      try {
        await writeEditedFile(file.physical, file.updated, file.original, file.mode);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length > 1) throw new Error(failures.map(failure => String(failure)).join("\n"));
    throw error;
  }
  return files.map(file => file.path);
}
