import { writeFile } from "node:fs/promises";
import { createAnalysisSession } from "../vexa-ts/compiler/lsp/analysisSession";
import { symbolDetail, symbolKindToCompletionKind } from "../vexa-ts/compiler/lsp/completionModel";

async function main(): Promise<void> {
  const { analysis } = createAnalysisSession("0");
  if (!analysis) throw new Error("Unable to analyze standard symbols");
  const symbols = analysis.getVisibleSymbolsAt(0, 0).map((symbol) => ({
    label: symbol.name,
    kind: symbolKindToCompletionKind(symbol),
    detail: symbolDetail(symbol),
    type: symbol.valueType
  }));
  const output = new URL("../vexa-ts/compiler/lsp/standard-symbols.json", import.meta.url);
  await writeFile(output, "[\n" + symbols.map((symbol) => "  " + JSON.stringify(symbol)).join(",\n") + "\n]\n");
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
