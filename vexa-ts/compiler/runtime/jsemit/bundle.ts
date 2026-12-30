import { builtinType, namedType, objectTypeWithProperties, UNKNOWN_TYPE, type AnalysisType } from "compiler/analysis/types";
import type { ImportStatement } from "compiler/syntax/ast";
import { extname } from "compiler/utils/path";
import { textModuleSourceSpecifier } from "../textModuleImports";

function assetLiteral(value: unknown): string {
  // JSON keys are always data, even when JavaScript would interpret one as a prototype setter.
  return JSON.stringify(value).replace(/([,{])"__proto__":/g, '$1["__proto__"]:');
}

function jsonValueType(value: unknown): AnalysisType {
  if (typeof value === "string") {
    return builtinType("string");
  }
  if (typeof value === "number") {
    return builtinType("number");
  }
  if (typeof value === "boolean") {
    return builtinType("boolean");
  }
  if (value === null) {
    return builtinType("null");
  }
  if (Array.isArray(value)) {
    return namedType("Array", [value.length > 0 ? jsonValueType(value[0]) : UNKNOWN_TYPE]);
  }
  if (typeof value === "object") {
    const properties = new Map<string, AnalysisType>();
    for (const [key, propertyValue] of Object.entries(value as Record<string, unknown>)) {
      properties.set(key, jsonValueType(propertyValue));
    }
    return objectTypeWithProperties(properties);
  }
  return UNKNOWN_TYPE;
}

export function assetImportBindingNames(statement: ImportStatement): string[] {
  const names: string[] = [];
  if (statement.defaultImport) {
    names.push(statement.defaultImport.name);
  }
  if (statement.namespaceImport) {
    names.push(statement.namespaceImport.name);
  }
  for (const specifier of statement.specifiers) {
    names.push((specifier.local ?? specifier.imported).name);
  }
  return names;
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
  const jsonModule = !explicitText && extension === ".json";
  const value = jsonModule ? JSON.parse(source) : source;
  const literal = assetLiteral(value);
  const importedType = jsonModule ? jsonValueType(value) : builtinType("string");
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
