import { lstat, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "../compiler/utils/path";
import main from "../../shared/starter/main.vx.txt?text";
import test from "../../shared/starter/main.test.vx.txt?text";
import config from "../../shared/starter/vexascript.json.txt?text";

const projectFiles = [
  { name: "main.vx", source: main },
  { name: "main.test.vx", source: test },
  { name: "vexascript.json", source: config }
];

export async function initializeProject(args: string[]): Promise<void> {
  if (args.length > 1) throw new Error("Expected at most one project directory");
  const directory = resolve(process.cwd(), args[0] ?? ".");
  await mkdir(directory, { recursive: true });
  // Check all destinations before writing. Exclusive creation also guards
  // against another writer creating a file after this check.
  for (const file of projectFiles) {
    try {
      await lstat(resolve(directory, file.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error(`Cannot initialize project: '${file.name}' already exists`);
  }
  for (const file of projectFiles) {
    await writeFile(resolve(directory, file.name), file.source, { flag: "wx" });
  }
  console.log("Created main.vx, main.test.vx and vexascript.json");
}
