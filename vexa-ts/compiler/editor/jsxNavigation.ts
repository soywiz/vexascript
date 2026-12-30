import type { Location } from "vscode-languageserver/node.js";
import { pathToUri } from "./importFixes";
import { nodeRange } from "./ranges";
import { type ResolveContext } from "./crossFileContext";
import { resolveTypeDefinitionAcrossFiles } from "./crossFileTypeResolution";
import { resolveNodeModulesMemberDefinition } from "./crossFileMemberDefinitionSources";

export async function resolveJsxDefinition(context: ResolveContext, characters: number[]): Promise<Location | null> {
  const analysis = context.session.analysis;
  if (!analysis) {
    return null;
  }
  for (const character of characters) {
    const element = analysis.getJsxElementResolutionAt(context.line, character);
    if (element) {
      const definition = await resolveTypeDefinitionAcrossFiles(context, element.resolution.symbol.name);
      const range = definition ? nodeRange(definition.declaration.name) : null;
      if (definition && range) {
        return { uri: pathToUri(definition.filePath), range };
      }
    }

    const attribute = analysis.getJsxAttributeResolutionAt(context.line, character);
    const ownerTypeName = attribute?.resolution.ownerTypeName;
    if (attribute && ownerTypeName) {
      const definition = await resolveNodeModulesMemberDefinition(
        context,
        ownerTypeName,
        attribute.resolution.attribute.name
      );
      if (definition) {
        return definition;
      }
    }
  }
  return null;
}
