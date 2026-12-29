import { writeFile } from "node:fs/promises";
import { renderSyntaxTarget, SYNTAX_TARGETS } from "../vexa-ts/compiler/syntax";

async function main(): Promise<void> {
  const output = new URL("../vexa-ts/compiler/syntax-assets/", import.meta.url);
  await Promise.all(SYNTAX_TARGETS.filter((target) => target !== "textmate").map((target) =>
    writeFile(new URL(target + ".txt", output), renderSyntaxTarget(target) + "\n")
  ));
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
