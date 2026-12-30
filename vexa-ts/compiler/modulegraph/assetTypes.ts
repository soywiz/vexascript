import { combineTypes } from "compiler/analysis/typeOperations";
import { arrayType, builtinType, ObjectType, objectTypeWithProperties, UNKNOWN_TYPE, type AnalysisType } from "compiler/analysis/types";
import { textModuleSourceSpecifier } from "compiler/runtime/textModuleImports";
import type { ImportStatement } from "compiler/syntax/ast";
import { extname } from "compiler/utils/path";
import { markInvalidImportedBinding, setImportedSymbolType, type ImportedSymbolResolution } from "./importedSymbols";

export function isTextAsset(specifier: string, path: string): boolean {
  const extension = extname(path).toLowerCase();
  return textModuleSourceSpecifier(specifier) !== null || extension === ".txt" || extension === ".css";
}

export function isAsset(specifier: string, path: string): boolean {
  return isTextAsset(specifier, path) || extname(path).toLowerCase() === ".json";
}

export function readJSONAssetValue(value: unknown): AnalysisType {
  if (value === null) {
    return builtinType("null");
  }
  if (Array.isArray(value)) {
    return arrayType(
      value.length === 0
        ? UNKNOWN_TYPE
        : combineTypes(value.map((element) => readJSONAssetValue(element)))
    );
  }
  switch (typeof value) {
    case "string":
      return builtinType("string");
    case "number":
      return builtinType("number");
    case "boolean":
      return builtinType("boolean");
    case "object":
      return objectTypeWithProperties(
        new Map(Object.entries(value as Record<string, unknown>).map(([name, member]) => [
          name,
          readJSONAssetValue(member)
        ]))
      );
    default:
      return UNKNOWN_TYPE;
  }
}

export function bindAssetImports(
  statement: ImportStatement,
  type: AnalysisType | null,
  symbols: Map<string, ImportedSymbolResolution>
): void {
  for (const binding of [statement.defaultImport, statement.namespaceImport]) {
    if (!binding) continue;
    if (type) setImportedSymbolType(symbols, binding.name, type);
    else markInvalidImportedBinding(symbols, binding.name);
  }
  for (const specifier of statement.specifiers) {
    const name = (specifier.local ?? specifier.imported).name;
    const member = type instanceof ObjectType ? type.properties.get(specifier.imported.name) : undefined;
    if (member) setImportedSymbolType(symbols, name, member);
    else markInvalidImportedBinding(symbols, name);
  }
}
