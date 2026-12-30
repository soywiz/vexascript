import { Identifier, ImportStatement, type Node, type Program } from "compiler/syntax/ast";
import { childNodes } from "compiler/syntax/traversal";
import type { ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import type { Analysis } from "./Analysis";

function recordImportTypes(node: Node, imported: Set<string>, used: Set<string>): void {
  if (node instanceof ImportStatement) return;
  if (node instanceof Identifier) {
    // Compound annotations keep their original spelling in one identifier.
    // Use whole names, including $ and Unicode letters, just as the lexer does.
    const parts = node.name.match(/[$_\p{L}\p{N}]+/gu);
    if (!parts || parts[0] === node.name) return;
    for (const part of parts) if (imported.has(part)) used.add(part);
    return;
  }
  for (const child of childNodes(node)) recordImportTypes(child, imported, used);
}

function usedExtensionImports(
  analysis: Analysis,
  imports: ReadonlyMap<string, ImportedSymbolResolution>,
  bindings: Set<Node>
): Set<string> {
  const names = new Set<string>();
  const receivers = new Map<string, Set<string>>();
  for (const { symbol, identifier } of analysis.getIdentifierResolutions()) {
    if (symbol.node !== identifier) bindings.add(symbol.node);
    const receiver = symbol.implicitReceiverExtensionReceiver;
    if (receiver) {
      const members = receivers.get(receiver) ?? new Set<string>();
      members.add(symbol.name);
      receivers.set(receiver, members);
    }
  }
  for (const { symbol } of analysis.getOperatorResolutions()) bindings.add(symbol.node);
  for (const { declaration } of analysis.getExtensionPropertyResolutions()) bindings.add(declaration);

  for (const [name, resolution] of imports) {
    const origin = resolution.declarationOrigin;
    if (!origin) continue;
    const declaration = origin.statement;
    const receiver = "receiverType" in declaration ? declaration.receiverType : undefined;
    if (bindings.has(declaration) ||
        ("name" in declaration && declaration.name instanceof Identifier && bindings.has(declaration.name)) ||
        (receiver instanceof Identifier && receivers.get(receiver.name)?.has(origin.exportedName))) {
      names.add(name);
    }
  }
  return names;
}

export function unusedImports(
  program: Program,
  analysis: Analysis,
  imports: ReadonlyMap<string, ImportedSymbolResolution>
): Identifier[] {
  const bindings: Identifier[] = [];
  for (const statement of program.body) {
    if (!(statement instanceof ImportStatement)) continue;
    if (statement.defaultImport) bindings.push(statement.defaultImport);
    if (statement.namespaceImport) bindings.push(statement.namespaceImport);
    for (const specifier of statement.specifiers) bindings.push(specifier.local ?? specifier.imported);
  }
  if (!bindings.length) return [];

  const used = new Set<Node>();
  const names = usedExtensionImports(analysis, imports, used);
  recordImportTypes(program, new Set(bindings.map(binding => binding.name)), names);
  return bindings.filter(binding => !used.has(binding) && !names.has(binding.name));
}
