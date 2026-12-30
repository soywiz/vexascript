import { builtinType, type AnalysisType } from "compiler/analysis/types";
import { isTextAsset, readJSONAssetValue } from "compiler/modulegraph/assetTypes";
import type { ImportStatement } from "compiler/syntax/ast";
import { extname } from "compiler/utils/path";
import { textModuleSourceSpecifier } from "../textModuleImports";

function assetLiteral(value: unknown): string {
  // JSON keys are always data, even when JavaScript would interpret one as a prototype setter.
  return JSON.stringify(value).replace(/([,{])"__proto__":/g, '$1["__proto__"]:');
}

export function assetBindings(
  statement: ImportStatement,
  assetPath: string,
  source: string
): { code: string; importedType: AnalysisType } {
  const extension = extname(assetPath).toLowerCase();
  const explicitText = textModuleSourceSpecifier(statement.from.value) !== null;
  if (!explicitText && extension === ".css" && statement.sideEffectOnly === true) {
    return {
      code: [
        'if (typeof document !== "undefined") {',
        '  const style = document.createElement("style");',
        `  style.textContent = ${JSON.stringify(source)};`,
        "  document.head.appendChild(style);",
        "}"
      ].join("\n"),
      importedType: builtinType("string")
    };
  }
  const jsonModule = !isTextAsset(statement.from.value, assetPath);
  const value = jsonModule ? JSON.parse(source) : source;
  const literal = assetLiteral(value);
  const importedType = jsonModule ? readJSONAssetValue(value) : builtinType("string");
  const lines: string[] = [];

  if (statement.defaultImport) {
    lines.push(`const ${statement.defaultImport.name} = ${literal};`);
  }
  if (statement.namespaceImport) {
    lines.push(`const ${statement.namespaceImport.name} = ${literal};`);
  }
  for (const specifier of statement.specifiers) {
    const localName = (specifier.local ?? specifier.imported).name;
    lines.push(`const ${localName} = ${literal}[${JSON.stringify(specifier.imported.name)}];`);
  }

  return { code: lines.join("\n"), importedType };
}
