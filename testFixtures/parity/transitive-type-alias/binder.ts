import { Identifier } from "./types/ast.ts";
import { SymbolInfo } from "./model.ts";
export function wrap(name: Identifier): SymbolInfo {
  return new SymbolInfo(name);
}
