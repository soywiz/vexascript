import { Identifier } from "compiler/syntax/ast";
import type { FunctionParameter, Program, TypeAliasStatement } from "compiler/syntax/ast";
import type { Hover, Location, MarkupContent } from "vscode-languageserver/node.js";
import { fromSourceRange, nodeRange } from "./ranges";
import { formatTypeParameters } from "./functionTypeDisplay";
import type { Analysis, AnalysisSymbol } from "compiler/analysis/Analysis";
import { formatCallType } from "compiler/analysis/types";
import { declarationIndexForStatements } from "compiler/analysis/declarationIndex";
import { documentationIdentifier, findDocumentationParameterReference } from "./documentationNavigation";
import { readDocumentationForSymbol, readDocumentationFromNamedNode } from "./documentation";
import { annotationReferenceAt, annotationLabel } from "./annotationNavigation";

function parameterHoverValue(parameter: FunctionParameter, referenceName: string): string {
  const typeLabel = parameter.typeAnnotation?.name ?? "unknown";
  return `parameter ${referenceName}: ${typeLabel}`;
}

export type CursorTarget =
  | { kind: "documentationParameter"; line: number; character: number; reference: NonNullable<ReturnType<typeof findDocumentationParameterReference>> }
  | { kind: "annotation"; line: number; character: number; reference: NonNullable<ReturnType<typeof annotationReferenceAt>> }
  | { kind: "analysis"; line: number; character: number; symbolAt: ReturnType<Analysis["getSymbolAt"]>; definition: ReturnType<Analysis["getDefinitionAt"]>; hover: ReturnType<Analysis["getHoverAt"]> };

export function candidateCharacters(character: number): number[] {
  const candidates = [character];
  if (character > 0) {
    candidates.push(character - 1);
  }
  candidates.push(character + 1);
  return candidates;
}

export function resolveCursorTarget(
  analysis: Analysis,
  line: number,
  character: number,
  program?: Program
): CursorTarget | null {
  for (const candidate of candidateCharacters(character)) {
    const documentationReference = program
      ? findDocumentationParameterReference(program, line, candidate)
      : null;
    if (documentationReference) {
      return { kind: "documentationParameter", line, character: candidate, reference: documentationReference };
    }

    const annotationReference = annotationReferenceAt(program, line, candidate);
    if (annotationReference) {
      return { kind: "annotation", line, character: candidate, reference: annotationReference };
    }

    const symbolAt = analysis.getSymbolAt(line, candidate);
    const definition = analysis.getDefinitionAt(line, candidate);
    const hover = analysis.getHoverAt(line, candidate);
    if (symbolAt || definition || hover) {
      return {
        kind: "analysis",
        line,
        character: candidate,
        symbolAt,
        definition,
        hover
      };
    }
  }
  return null;
}

export function createDefinitionLocation(
  analysis: Analysis,
  uri: string,
  line: number,
  character: number,
  program?: Program
): Location | null {
  const target = resolveCursorTarget(analysis, line, character, program);
  if (!target) {
    return null;
  }
  if (target.kind === "documentationParameter") {
    const identifier = documentationIdentifier(target.reference);
    const range = identifier && nodeRange(identifier);
    return range ? { uri, range } : null;
  }
  if (target.kind === "annotation") {
    return {
      uri,
      range: target.reference.declarationRange
    };
  }
  if (!target.definition) {
    return null;
  }

  return {
    uri,
    range: target.definition.range
  };
}

function objectPropertySeparatorIndex(text: string): number {
  let quote: string | null = null;
  let escaped = false;
  let parentheses = 0;
  let brackets = 0;
  let angles = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") parentheses += 1;
    else if (character === ")") parentheses = Math.max(0, parentheses - 1);
    else if (character === "[") brackets += 1;
    else if (character === "]") brackets = Math.max(0, brackets - 1);
    else if (character === "<") angles += 1;
    else if (character === ">") angles = Math.max(0, angles - 1);
    else if (character === ":" && parentheses === 0 && brackets === 0 && angles === 0) return index;
  }
  return -1;
}

function formatTypeTextForHover(typeText: string): string {
  const lines: string[] = [];
  let line = "";
  let indent = 0;
  const delimiters: string[] = [];
  let quote: string | null = null;
  let escaped = false;

  const trimLineEnd = (): void => {
    line = line.replace(/\s+$/, "");
  };
  const writeIndent = (): void => {
    if (line.length === 0) line = "  ".repeat(indent);
  };
  const nextLine = (): void => {
    trimLineEnd();
    lines.push(line);
    line = "";
  };

  for (let index = 0; index < typeText.length; index += 1) {
    const character = typeText[index]!;
    if (quote) {
      line += character;
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      writeIndent();
      line += character;
      quote = character;
      continue;
    }
    if (character === "{") {
      writeIndent();
      trimLineEnd();
      const previousCharacter = line.at(-1);
      line += line.trim().length === 0 || previousCharacter === "<" || previousCharacter === "(" || previousCharacter === "["
        ? "{"
        : " {";
      delimiters.push(character);
      indent += 1;
      nextLine();
      continue;
    }
    if (character === "}") {
      trimLineEnd();
      if (line.trim().length > 0) {
        if (!line.endsWith(";")) line += ";";
        nextLine();
      }
      indent = Math.max(0, indent - 1);
      line = `${"  ".repeat(indent)}}`;
      if (delimiters.at(-1) === "{") delimiters.pop();
      continue;
    }
    if (character === "(" || character === "[" || character === "<") {
      writeIndent();
      line += character;
      delimiters.push(character);
      continue;
    }
    if (character === ")" || character === "]" || character === ">") {
      writeIndent();
      line += character;
      const expectedOpening = character === ")" ? "(" : character === "]" ? "[" : "<";
      if (delimiters.at(-1) === expectedOpening) delimiters.pop();
      continue;
    }
    if ((character === "," || character === ";") && delimiters.at(-1) === "{") {
      trimLineEnd();
      if (!line.endsWith(";")) line += ";";
      nextLine();
      continue;
    }
    if (character === ",") {
      trimLineEnd();
      line += ", ";
      while (/\s/.test(typeText[index + 1] ?? "")) index += 1;
      continue;
    }
    if (character === "?") {
      const remaining = typeText.slice(index + 1);
      const nextNonWhitespace = remaining.match(/\S/)?.[0];
      if (nextNonWhitespace && [",", ";", "}", ")", "]", ">"].includes(nextNonWhitespace)) {
        if (delimiters.at(-1) === "{") {
          const separatorIndex = objectPropertySeparatorIndex(line);
          const propertyName = separatorIndex >= 0 ? line.slice(0, separatorIndex).trim() : "";
          if (propertyName && !propertyName.startsWith("[")) {
            line = `${line.slice(0, separatorIndex)}?:${line.slice(separatorIndex + 1)}`;
            continue;
          }
        }
        line += " | undefined";
        continue;
      }
    }
    if (/\s/.test(character)) {
      if (line.length > 0 && !line.endsWith(" ")) line += " ";
      continue;
    }
    writeIndent();
    line += character;
  }

  trimLineEnd();
  if (line.length > 0) lines.push(line);
  return lines.join("\n").replace(/\[(string|number|symbol)\]:/g, "[key: $1]:");
}

export function createTypescriptHoverContents(declaration: string, documentation?: string): MarkupContent {
  const code = `\`\`\`typescript\n${declaration}\n\`\`\``;
  return {
    kind: "markdown",
    value: documentation ? `${code}\n\n${documentation}` : code
  };
}

export function createTypedHoverContents(
  label: string,
  typeLabel: string,
  documentation?: string
): MarkupContent {
  return createTypescriptHoverContents(
    `${label}: ${formatTypeTextForHover(typeLabel)}`,
    documentation
  );
}

function createAnalysisHoverContents(hoverText: string, documentation?: string): MarkupContent {
  const separatorIndex = hoverText.indexOf(": ");
  if (separatorIndex < 0) {
    return createTypescriptHoverContents(hoverText, documentation);
  }
  return createTypedHoverContents(
    hoverText.slice(0, separatorIndex),
    hoverText.slice(separatorIndex + 2),
    documentation
  );
}

export function createTypeAliasHoverContentsFromDeclaration(
  typeAlias: TypeAliasStatement,
  name: string,
  typeLabel: string,
  documentation?: string
): MarkupContent {
  const typeParameters = formatTypeParameters(typeAlias.typeParameters?.map(parameter => parameter.name.name));
  const declaration = `type ${name}${typeParameters} = ${formatTypeTextForHover(typeLabel)}`;
  return createTypescriptHoverContents(declaration, documentation);
}

export function createLocalTypeHoverContents(
  program: Program | undefined,
  symbol: AnalysisSymbol,
  typeLabel: string,
  documentation?: string
): MarkupContent | null {
  if (!program || symbol.kind !== "class") return null;
  const declarations = declarationIndexForStatements(program.body);
  const alias = declarations.typeAliases.find(candidate => candidate.name === symbol.node);
  if (alias) return createTypeAliasHoverContentsFromDeclaration(alias, symbol.name, typeLabel, documentation);
  const declaration = declarations.interfaces.find(candidate => candidate.name === symbol.node);
  if (!declaration) return null;
  const parameters = formatTypeParameters(declaration.typeParameters?.map(parameter => parameter.name.name));
  return createTypescriptHoverContents("interface " + symbol.name + parameters, documentation);
}

export function createHover(
  analysis: Analysis,
  line: number,
  character: number,
  program?: Program,
  options: {
    externalDeclarations?: readonly import("compiler/syntax/ast").Statement[] | undefined;
    ambientModuleDeclarations?: ReadonlyMap<string, import("compiler/syntax/ast").Statement[]> | undefined;
    importedSymbols?: ReadonlyMap<string, import("compiler/modulegraph/importedSymbols").ImportedSymbolResolution> | undefined;
  } = {}
): Hover | null {
  const target = resolveCursorTarget(analysis, line, character, program);
  if (!target) {
    return null;
  }
  if (target.kind === "documentationParameter") {
    const { parameter, referenceName, referenceRange } = target.reference;
    return {
      contents: createAnalysisHoverContents(parameterHoverValue(parameter, referenceName)),
      range: fromSourceRange(referenceRange)
    };
  }
  if (target.kind === "annotation") {
    return {
      contents: createTypescriptHoverContents(annotationLabel(target.reference.declaration)),
      range: target.reference.referenceRange
    };
  }
  if (!target.hover) {
    return null;
  }

  const hoverTypeText = target.hover.contents;
  const symbolNode = target.symbolAt?.symbol.node;
  const documentation =
    program && symbolNode instanceof Identifier
      ? readDocumentationForSymbol(program, symbolNode as Identifier, options)
      : undefined;
  const typeContents = target.symbolAt
    ? createLocalTypeHoverContents(
        program,
        target.symbolAt.symbol,
        target.symbolAt.symbol.valueType,
        documentation
      )
    : null;
  if (typeContents) {
    return {
      contents: typeContents,
      range: target.hover.range
    };
  }
  if (target.symbolAt?.symbol.implicitReceiver) {
    const symbol = target.symbolAt.symbol;
    const selected = analysis.getSelectedCallResolutionAt(line, character);
    if (selected && selected.callee instanceof Identifier && selected.callee.name === symbol.name) {
      const declaration = selected.overload.methodOrigin?.declaration;
      const methodDocumentation = declaration ? readDocumentationFromNamedNode(declaration) : documentation;
      return {
        contents: createTypedHoverContents(`method ${symbol.name}`, formatCallType(selected.resolvedOverload), methodDocumentation),
        range: target.hover.range
      };
    }
  }
  if (target.symbolAt?.symbol.kind === "variable") {
    const importedResolution = options.importedSymbols?.get(target.symbolAt.symbol.name);
    const isReadonly = importedResolution !== undefined || target.symbolAt.symbol.isReadonly === true;
    const declarationKeyword = isReadonly ? "const" : "let";
    return {
      contents: createTypescriptHoverContents(
        `${declarationKeyword} ${target.symbolAt.symbol.name}: ${formatTypeTextForHover(target.symbolAt.symbol.valueType)}`,
        documentation
      ),
      range: target.hover.range
    };
  }
  return {
    contents: createAnalysisHoverContents(hoverTypeText, documentation),
    range: target.hover.range
  };
}
