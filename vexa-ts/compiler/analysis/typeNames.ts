export class TypeNameShape {
  constructor(
    public readonly baseName: string,
    public readonly typeArguments: readonly string[],
    public readonly arrayDepth: number
  ) {}
}

export interface OptionalTypeNameSuffix {
  typeName: string;
  optional: boolean;
}

export interface ArraySuffixTypeName {
  elementTypeName: string;
  arrayDepth: number;
}

export interface TemplateLiteralTypeSegment {
  kind: "text" | "type";
  value: string;
}

export class ConditionalTypeText {
  constructor(
    public readonly checkTypeText: string,
    public readonly extendsTypeText: string,
    public readonly trueTypeText: string,
    public readonly falseTypeText: string
  ) {}
}

export interface ReadonlyContainerTypeText {
  kind: "array" | "tuple";
  elementTypeText?: string;
  tupleElementTypeTexts?: string[];
  tupleRestIndex?: number;
}

export interface MappedTypeMemberText {
  readonlyModifier?: "readonly" | "+readonly" | "-readonly";
  keyParameterName: string;
  keySourceText: string;
  keyRemapText?: string;
  optionalModifier?: "?" | "+?" | "-?";
  valueTypeText: string;
}

export interface AssertionTypePredicateText {
  targetText: string;
  assertedTypeText?: string;
}

class TypeTextDepths {
  constructor(
    public angle: number = 0,
    public paren: number = 0,
    public bracket: number = 0,
    public brace: number = 0
  ) {}

  get isTopLevel(): boolean {
    return this.angle === 0 && this.paren === 0 && this.bracket === 0 && this.brace === 0;
  }
}

interface FunctionTypeParameterText {
  name: string;
  constraintTypeName?: string;
  defaultTypeName?: string;
}

const TYPE_TEXT_CACHE_LIMIT = 8192;
const topLevelTypePartsCache = new Map<string, string[]>();
const typeNameShapeCache = new Map<string, TypeNameShape>();
const conditionalTypeTextCache = new Map<string, ConditionalTypeText>();
const conditionalTypeTextMissCache = new Set<string>();

function isTypeTextCacheFull(size: number): boolean {
  return size >= TYPE_TEXT_CACHE_LIMIT;
}

function cacheTypeNameShape(key: string, value: TypeNameShape): TypeNameShape {
  if (isTypeTextCacheFull(typeNameShapeCache.size)) typeNameShapeCache.clear();
  typeNameShapeCache.set(key, value);
  return value;
}

function cacheTopLevelTypeParts(key: string, value: string[]): string[] {
  if (isTypeTextCacheFull(topLevelTypePartsCache.size)) topLevelTypePartsCache.clear();
  topLevelTypePartsCache.set(key, value);
  return value;
}

function cacheConditionalTypeText(
  key: string,
  value: ConditionalTypeText
): ConditionalTypeText {
  if (isTypeTextCacheFull(conditionalTypeTextCache.size)) conditionalTypeTextCache.clear();
  conditionalTypeTextCache.set(key, value);
  return value;
}

function cacheMissingConditionalTypeText(key: string): void {
  if (isTypeTextCacheFull(conditionalTypeTextMissCache.size)) conditionalTypeTextMissCache.clear();
  conditionalTypeTextMissCache.add(key);
}

function quoteIsEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  while (index > 0 && text.charAt(index - 1) === "\\") {
    backslashes += 1;
    index -= 1;
  }
  return backslashes % 2 !== 0;
}

function scanTypeText(
  text: string,
  visit: (character: string, index: number, isTopLevel: boolean) => boolean | void
): void {
  const depths = new TypeTextDepths();
  let quote: string | null = null;

  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    const previous = index > 0 ? text.charAt(index - 1) : "";

    if (quote) {
      if (character === quote && !quoteIsEscaped(text, index)) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }

    const isTopLevel = depths.isTopLevel;
    if (visit(character, index, isTopLevel) === false) {
      return;
    }

    if (character === "<") depths.angle += 1;
    else if (character === ">" && previous !== "=") depths.angle = Math.max(0, depths.angle - 1);
    else if (character === "(") depths.paren += 1;
    else if (character === ")") depths.paren = Math.max(0, depths.paren - 1);
    else if (character === "[") depths.bracket += 1;
    else if (character === "]") depths.bracket = Math.max(0, depths.bracket - 1);
    else if (character === "{") depths.brace += 1;
    else if (character === "}") depths.brace = Math.max(0, depths.brace - 1);
  }
}

interface InlineTypeReference {
  moduleName: string;
  exportedName: string;
  bindingName: string;
}

export function inlineTypeReferences(text: string): InlineTypeReference[] {
  if (!text.includes("import(")) return [];
  const references: InlineTypeReference[] = [];
  const pattern = /import\(("(?:[^"\\]|\\.)*")\)\.([A-Za-z_$][\w$]*)/y;
  scanTypeText(text, (character, index) => {
    if (character !== "i" || (index > 0 && /[\w$]/.test(text.charAt(index - 1)))) return;
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (match) {
      references.push({ moduleName: JSON.parse(match[1]!), exportedName: match[2]!, bindingName: match[0] });
    }
  });
  return references;
}

/** Splits type text at delimiters that are outside all nested type structures. */
export function splitTopLevelDelimitedTypeText(
  text: string,
  delimiters: ReadonlySet<string> = new Set([","])
): string[] {
  const parts: string[] = [];
  let partStart = 0;

  scanTypeText(text, (character, index, isTopLevel) => {
    if (isTopLevel && delimiters.has(character)) {
      const part = text.slice(partStart, index).trim();
      if (part.length > 0) {
        parts.push(part);
      }
      partStart = index + 1;
    }
  });

  const finalPart = text.slice(partStart).trim();
  if (finalPart.length > 0) {
    parts.push(finalPart);
  }
  return parts;
}

/** Finds a character that is outside all nested type structures. */
export function findTopLevelTypeCharacter(text: string, target: string): number {
  if (!text.includes(target)) return -1;
  let foundIndex = -1;
  scanTypeText(text, (character, index, isTopLevel) => {
    if (isTopLevel && character === target) {
      foundIndex = index;
      return false;
    }
    return true;
  });
  return foundIndex;
}

/** Finds the delimiter matching an opening delimiter, ignoring delimiters in quoted text. */
export function findMatchingTypeDelimiter(
  text: string,
  openIndex: number,
  open: string,
  close: string
): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = openIndex; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote) {
      if (character === quote && !quoteIsEscaped(text, index)) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === open) depth += 1;
    if (character === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function splitTypeArgumentText(argumentBody: string): string[] {
  return splitTopLevelDelimitedTypeText(argumentBody);
}

export function parseTypePredicateTarget(typeName: string): string | null {
  return parseTypePredicateText(typeName)?.typeText ?? null;
}

export function parseTypePredicateText(typeName: string): { parameter: string; typeText: string } | null {
  if (!typeName.includes(" is ")) return null;
  const match = /^([A-Za-z_$][\w$]*)\s+is\s+(.+)$/.exec(typeName.trim());
  return match ? { parameter: match[1]!, typeText: match[2]! } : null;
}

export function parseAssertionTypePredicateText(typeName: string): AssertionTypePredicateText | null {
  const normalized = stripEnclosingTypeParens(typeName.trim());
  const match = /^asserts\s+([A-Za-z_$][\w$]*|this)(?:\s+is\s+(.+))?$/.exec(normalized);
  if (!match?.[1]) {
    return null;
  }
  return {
    targetText: match[1],
    ...(match[2]?.trim() ? { assertedTypeText: match[2].trim() } : {})
  };
}

export function splitOptionalTypeSuffix(typeName: string): OptionalTypeNameSuffix {
  const trimmed = typeName.trim();
  if (!trimmed.endsWith("?")) {
    return { typeName: trimmed, optional: false };
  }

  let trailingQuestionAtTopLevel = false;
  scanTypeText(trimmed, (character, index, isTopLevel) => {
    if (isTopLevel && index === trimmed.length - 1 && character === "?") {
      trailingQuestionAtTopLevel = true;
      return false;
    }
    return true;
  });

  if (!trailingQuestionAtTopLevel) {
    return { typeName: trimmed, optional: false };
  }
  return {
    typeName: trimmed.slice(0, -1).trimEnd(),
    optional: true
  };
}

export function parseTypeNameShape(typeName: string): TypeNameShape {
  const cached = typeNameShapeCache.get(typeName);
  if (cached) return cached;
  let remaining = typeName.trim();
  let arrayDepth = 0;
  while (remaining.endsWith("[]")) {
    arrayDepth += 1;
    remaining = remaining.slice(0, -2).trim();
  }

  const genericStart = remaining.indexOf("<");
  if (genericStart < 0 || !remaining.endsWith(">")) {
    return cacheTypeNameShape(typeName, new TypeNameShape(remaining, [], arrayDepth));
  }

  const baseName = remaining.slice(0, genericStart).trim();
  const argumentBody = remaining.slice(genericStart + 1, -1).trim();
  return cacheTypeNameShape(
    typeName,
    new TypeNameShape(baseName, splitTypeArgumentText(argumentBody), arrayDepth)
  );
}

export function baseTypeName(typeName: string): string {
  return parseTypeNameShape(typeName).baseName;
}

/** Maps VexaScript primitive type names to their JavaScript boxed equivalents. */
export function boxedPrimitiveTypeName(typeName: string): string {
  if (typeName === "int" || typeName === "number" || typeName === "numeric") {
    return "Number";
  }
  if (typeName === "string") {
    return "String";
  }
  if (typeName === "boolean") {
    return "Boolean";
  }
  if (typeName === "bigint" || typeName === "long") {
    return "BigInt";
  }
  return typeName;
}

function isTypeTextWhitespace(character: string): boolean {
  const code = character.charCodeAt(0);
  return (code >= 0x09 && code <= 0x0d)
    || code === 0x20
    || code === 0xa0
    || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028
    || code === 0x2029
    || code === 0x202f
    || code === 0x205f
    || code === 0x3000
    || code === 0xfeff;
}

function isTypeTextIdentifierStart(character: string): boolean {
  const code = character.charCodeAt(0);
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95
    || code === 36;
}

function isTypeTextIdentifierPart(character: string): boolean {
  const code = character.charCodeAt(0);
  return isTypeTextIdentifierStart(character) || (code >= 48 && code <= 57);
}

export function substituteTypeNameText(typeName: string, substitutions: ReadonlyMap<string, string>): string {
  const substituteIdentifierTokens = (text: string, replaceNames = true): string => {
    let result = "";
    let index = 0;
    let quote: string | null = null;

    const previousNonWhitespaceCharacter = (start: number): string | null => {
      for (let cursor = start - 1; cursor >= 0; cursor -= 1) {
        const character = text.charAt(cursor);
        if (!isTypeTextWhitespace(character)) {
          return character;
        }
      }
      return null;
    };
    const nextNonWhitespaceCharacter = (start: number): string | null => {
      for (let cursor = start; cursor < text.length; cursor += 1) {
        const character = text.charAt(cursor);
        if (!isTypeTextWhitespace(character)) {
          return character;
        }
      }
      return null;
    };

    while (index < text.length) {
      const character = text.charAt(index);

      if (quote) {
        result += character;
        if (character === quote && !quoteIsEscaped(text, index)) {
          quote = null;
        }
        index += 1;
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
        result += character;
        index += 1;
        continue;
      }

      if (character === "{") {
        let end = index + 1;
        while (end < text.length && isTypeTextWhitespace(text.charAt(end))) end += 1;
        if (text.charAt(end) === "}") {
          result += "{}";
          index = end + 1;
          continue;
        }
      }

      if (replaceNames && isTypeTextIdentifierStart(character)) {
        let end = index + 1;
        while (end < text.length && isTypeTextIdentifierPart(text.charAt(end))) {
          end += 1;
        }
        const identifier = text.slice(index, end);
        const replacement = substitutions.get(identifier);
        const previousSignificant = previousNonWhitespaceCharacter(index);
        const nextSignificant = nextNonWhitespaceCharacter(end);
        const optionalLabel = replacement && nextSignificant === "?" && /^\s*\?\s*:/.test(text.slice(end));
        if (replacement && previousSignificant !== "." && !optionalLabel
          && (nextSignificant !== ":" || previousSignificant === "?")) {
          result += replacement.includes("{") ? substituteIdentifierTokens(replacement, false) : replacement;
        } else {
          result += identifier;
        }
        index = end;
        continue;
      }

      result += character;
      index += 1;
    }

    return result;
  };

  const trimmed = typeName.trim();
  if (trimmed.endsWith("?")) {
    return `${substituteTypeNameText(stripEnclosingTypeParens(trimmed.slice(0, -1).trim()), substitutions)}?`;
  }

  const parsed = parseTypeNameShape(trimmed);
  // A callback can start with one generic parameter type and end with
  // a different generic return type. Its commas belong to the callback.
  if (parsed.typeArguments.length === 0 || !/^[A-Za-z_$][\w$.]*$/.test(parsed.baseName)) {
    return substituteIdentifierTokens(trimmed);
  }
  const substitutedBase = substitutions.get(parsed.baseName) ?? parsed.baseName;
  const substitutedArgs = parsed.typeArguments.map((argument) =>
    substituteTypeNameText(argument, substitutions)
  );

  // The arguments have already been substituted in the caller's scope.
  return `${substitutedBase}<${substitutedArgs.join(", ")}>${"[]".repeat(parsed.arrayDepth)}`;
}

export function splitTopLevelTypeText(typeName: string, separator: "|" | "&" | "," | "."): string[] {
  if (!typeName.includes(separator)) {
    const trimmed = typeName.trim();
    return trimmed ? [trimmed] : [];
  }
  const key = `${separator}:${typeName}`;
  const cached = topLevelTypePartsCache.get(key);
  if (cached) return [...cached];
  const result = cacheTopLevelTypeParts(
    key,
    splitTopLevelDelimitedTypeText(typeName, new Set<string>([separator]))
  );
  return [...result];
}

export function stripEnclosingTypeParens(typeName: string): string {
  const trimmed = typeName.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) {
    return trimmed;
  }
  if (findMatchingTypeDelimiter(trimmed, 0, "(", ")") !== trimmed.length - 1) {
    return trimmed;
  }
  return stripEnclosingTypeParens(trimmed.slice(1, -1));
}

/**
 * Strips an optional rest marker (`...`) and a labeled-element prefix
 * (`name:` or `name?:`) from a raw tuple element type string, returning just
 * the element's type text.
 */
export function tupleElementTypeText(elementText: string): string {
  let trimmed = elementText.trim();
  if (trimmed.startsWith("...")) {
    trimmed = trimmed.slice(3).trim();
  }
  const colonIndex = findTopLevelTypeCharacter(trimmed, ":");
  if (colonIndex >= 0) {
    const label = trimmed.slice(0, colonIndex).trim();
    if (/^[A-Za-z_$][\w$]*\??$/.test(label)) {
      return trimmed.slice(colonIndex + 1).trim();
    }
  }
  return trimmed;
}

export function parseTemplateLiteralTypeText(typeName: string): TemplateLiteralTypeSegment[] | null {
  const trimmed = typeName.trim();
  if (!trimmed.startsWith("`") || !trimmed.endsWith("`")) {
    return null;
  }

  const body = trimmed.slice(1, -1);
  const segments: TemplateLiteralTypeSegment[] = [];
  let cursor = 0;
  let textStart = 0;

  while (cursor < body.length) {
    if (body[cursor] === "$" && body[cursor + 1] === "{") {
      if (textStart < cursor) {
        segments.push({ kind: "text", value: body.slice(textStart, cursor) });
      }
      const typeStart = cursor + 2;
      let depth = 1;
      cursor = typeStart;
      while (cursor < body.length && depth > 0) {
        const character = body[cursor]!;
        if (character === "{") {
          depth += 1;
        } else if (character === "}") {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth !== 0) {
        return null;
      }
      segments.push({
        kind: "type",
        value: body.slice(typeStart, cursor - 1).trim()
      });
      textStart = cursor;
      continue;
    }
    cursor += 1;
  }

  if (textStart < body.length) {
    segments.push({ kind: "text", value: body.slice(textStart) });
  }

  if (segments.length === 0) {
    segments.push({ kind: "text", value: "" });
  }
  return segments;
}

export function parseConditionalTypeText(typeName: string): ConditionalTypeText | null {
  const cached = conditionalTypeTextCache.get(typeName);
  if (cached) return cached;
  if (conditionalTypeTextMissCache.has(typeName)) return null;
  const trimmed = typeName.trim();
  const questionIndex = findTopLevelTypeCharacter(trimmed, "?");
  if (questionIndex < 0) {
    cacheMissingConditionalTypeText(typeName);
    return null;
  }
  const branchText = trimmed.slice(questionIndex + 1);
  let branchCursor = 0;
  let nestedConditionalDepth = 0;
  let falseBranchSeparator = -1;
  while (branchCursor < branchText.length) {
    const remaining = branchText.slice(branchCursor);
    const nextQuestion = findTopLevelTypeCharacter(remaining, "?");
    const nextColon = findTopLevelTypeCharacter(remaining, ":");
    if (nextColon < 0) {
      break;
    }
    if (nextQuestion >= 0 && nextQuestion < nextColon) {
      nestedConditionalDepth += 1;
      branchCursor += nextQuestion + 1;
      continue;
    }
    if (nestedConditionalDepth === 0) {
      falseBranchSeparator = branchCursor + nextColon;
      break;
    }
    nestedConditionalDepth -= 1;
    branchCursor += nextColon + 1;
  }
  if (falseBranchSeparator < 0) {
    cacheMissingConditionalTypeText(typeName);
    return null;
  }

  const conditionText = trimmed.slice(0, questionIndex).trim();
  const trueTypeText = trimmed.slice(questionIndex + 1, questionIndex + 1 + falseBranchSeparator).trim();
  const falseTypeText = trimmed.slice(questionIndex + 1 + falseBranchSeparator + 1).trim();
  const extendsIndex = findTopLevelExtendsKeyword(conditionText);
  if (extendsIndex < 0) {
    cacheMissingConditionalTypeText(typeName);
    return null;
  }

  const checkTypeText = conditionText.slice(0, extendsIndex).trim();
  const extendsTypeText = conditionText.slice(extendsIndex + "extends".length).trim();
  if (!checkTypeText || !extendsTypeText || !trueTypeText || !falseTypeText) {
    cacheMissingConditionalTypeText(typeName);
    return null;
  }

  return cacheConditionalTypeText(typeName, new ConditionalTypeText(
    checkTypeText,
    extendsTypeText,
    trueTypeText,
    falseTypeText
  ));
}

export function parseTupleElements(body: string): ReadonlyContainerTypeText {
  const members = splitTopLevelTypeText(body, ",");
  const restIndex = members.findIndex((member) => member.startsWith("..."));
  return {
    kind: "tuple",
    tupleElementTypeTexts: members.map(tupleElementTypeText),
    ...(restIndex >= 0 ? { tupleRestIndex: restIndex } : {})
  };
}

export function parseReadonlyContainerTypeText(typeName: string): ReadonlyContainerTypeText | null {
  const trimmed = stripEnclosingTypeParens(typeName.trim());
  if (!trimmed.startsWith("readonly")) {
    return null;
  }

  const suffix = trimmed.slice("readonly".length);
  const inner = suffix.trim();
  if (!suffix.startsWith("[") && suffix.length === suffix.trimStart().length) {
    return null;
  }
  if (inner.startsWith("[") && inner.endsWith("]")) {
    return parseTupleElements(inner.slice(1, -1));
  }

  const arraySuffix = splitArraySuffixTypeName(inner) as ArraySuffixTypeName | null;
  if (arraySuffix) {
    return {
      kind: "array",
      elementTypeText: arraySuffix.elementTypeName + "[]".repeat(arraySuffix.arrayDepth - 1)
    };
  }

  return null;
}

export function parseMappedTypeMemberText(typeName: string): MappedTypeMemberText | null {
  const trimmed = typeName.trim().replace(/;$/, "").trim();
  let rest = trimmed;
  let readonlyModifier: MappedTypeMemberText["readonlyModifier"];

  const readonlyMatch = /^([+-]?readonly)\s+/.exec(rest);
  const modifier = readonlyMatch?.[1];
  if (readonlyMatch && (modifier === "readonly" || modifier === "+readonly" || modifier === "-readonly")) {
    readonlyModifier = modifier;
    const readonlyPrefix: string = readonlyMatch[0];
    rest = rest.slice(readonlyPrefix.length).trimStart();
  }

  if (!rest.startsWith("[")) {
    return null;
  }
  const closeBracketIndex = findMatchingTypeDelimiter(rest, 0, "[", "]");
  if (closeBracketIndex < 0) {
    return null;
  }

  const bracketBody = rest.slice(1, closeBracketIndex).trim();
  rest = rest.slice(closeBracketIndex + 1).trimStart();

  const optionalMatch = /^([+-]?\?)/.exec(rest);
  const optionalModifier = optionalMatch?.[1] as MappedTypeMemberText["optionalModifier"] | undefined;
  if (optionalMatch) {
    const optionalPrefix: string = optionalMatch[0];
    rest = rest.slice(optionalPrefix.length).trimStart();
  }

  if (!rest.startsWith(":")) {
    return null;
  }
  const valueTypeText = rest.slice(1).trim();
  if (!valueTypeText) {
    return null;
  }

  const inIndex = findTopLevelTypeKeyword(bracketBody, "in");
  if (inIndex < 0) {
    return null;
  }
  const keyParameterName = bracketBody.slice(0, inIndex).trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(keyParameterName)) {
    return null;
  }

  const sourceAndRemap = bracketBody.slice(inIndex + "in".length).trim();
  const asIndex = findTopLevelTypeKeyword(sourceAndRemap, "as");
  const keySourceText = (asIndex >= 0 ? sourceAndRemap.slice(0, asIndex) : sourceAndRemap).trim();
  let keyRemapText: string | undefined;
  if (asIndex >= 0) {
    keyRemapText = sourceAndRemap.slice(asIndex + "as".length).trim();
  }
  if (!keySourceText) {
    return null;
  }

  return {
    keyParameterName,
    keySourceText,
    ...(readonlyModifier ? { readonlyModifier } : {}),
    ...(keyRemapText ? { keyRemapText } : {}),
    ...(optionalModifier ? { optionalModifier } : {}),
    valueTypeText
  };
}

function findTopLevelExtendsKeyword(text: string): number {
  return findTopLevelTypeKeyword(text, "extends");
}

function findTopLevelTypeKeyword(text: string, keyword: string): number {
  let foundIndex = -1;
  scanTypeText(text, (_character, index, isTopLevel) => {
    if (!isTopLevel) {
      return;
    }
    if (text.slice(index, index + keyword.length) !== keyword) {
      return;
    }
    const before = index === 0 ? " " : text.charAt(index - 1);
    const after = index + keyword.length >= text.length ? " " : text.charAt(index + keyword.length);
    if (/\w/.test(before) || /\w/.test(after)) {
      return;
    }
    foundIndex = index;
    return false;
  });
  return foundIndex;
}

export interface FunctionTypeAnnotationParameter {
  name: string;
  typeName: string;
  optional?: boolean;
  rest?: boolean;
}

export interface FunctionTypeAnnotationShape {
  receiverTypeName?: string;
  parameters: FunctionTypeAnnotationParameter[];
  returnTypeName: string;
  typeParameters?: string[];
  typeParameterConstraints?: Record<string, string>;
  typeParameterDefaults?: Record<string, string>;
  constructor?: boolean;
}

function parseFunctionTypeParameterText(typeParameterText: string): FunctionTypeParameterText | null {
  const trimmed = typeParameterText.trim();
  if (!trimmed) {
    return null;
  }

  const defaultIndex = findTopLevelTypeCharacter(trimmed, "=");
  const beforeDefault = defaultIndex >= 0 ? trimmed.slice(0, defaultIndex).trim() : trimmed;
  const defaultTypeName = defaultIndex >= 0 ? trimmed.slice(defaultIndex + 1).trim() : "";
  let extendsIndex = findTopLevelExtendsKeyword(beforeDefault);
  if (extendsIndex < 0) {
    const compactExtendsIndex = beforeDefault.indexOf("extends");
    if (
      compactExtendsIndex > 0 &&
      /^[A-Za-z_$][\w$]*$/.test(beforeDefault.slice(0, compactExtendsIndex))
    ) {
      extendsIndex = compactExtendsIndex;
    }
  }
  const name = (extendsIndex >= 0 ? beforeDefault.slice(0, extendsIndex) : beforeDefault).trim();
  const constraintTypeName: string = extendsIndex >= 0
    ? beforeDefault.slice(extendsIndex + "extends".length).trim()
    : "";

  if (!name) {
    return null;
  }

  return {
    name,
    ...(constraintTypeName ? { constraintTypeName } : {}),
    ...(defaultTypeName ? { defaultTypeName } : {})
  };
}

export interface ObjectTypeAnnotationMember {
  name: string;
  typeName: string;
  optional?: boolean;
  readonly?: boolean;
  callSignature?: boolean;
}

/**
 * Parses a function type annotation text of the form `(param: Type, ...) => ReturnType`
 * into its structural parts. Returns null if the text does not look like a function type.
 */
export function parseFunctionTypeAnnotation(typeName: string): FunctionTypeAnnotationShape | null {
  if (!typeName.includes("=>") && !typeName.includes("->")) return null;
  const trimmed = typeName.trim();
  let working: string = trimmed;
  let constructor = false;

  if (working.startsWith("abstract ")) {
    working = working.slice("abstract ".length).trimStart();
  }
  if (working.startsWith("new")) {
    constructor = true;
    working = working.slice("new".length).trimStart();
  }

  const typeParameters: string[] = [];
  const typeParameterConstraints: Record<string, string> = {};
  const typeParameterDefaults: Record<string, string> = {};
  if (working.startsWith("<")) {
    const closeTypeParameterIndex = findMatchingTypeDelimiter(working, 0, "<", ">");
    if (closeTypeParameterIndex < 0) {
      return null;
    }
    const typeParameterBody = working.slice(1, closeTypeParameterIndex).trim();
    for (const part of splitTypeArgumentText(typeParameterBody)) {
      const parsedTypeParameter: FunctionTypeParameterText | null = parseFunctionTypeParameterText(part);
      if (!parsedTypeParameter) {
        continue;
      }
      typeParameters.push(parsedTypeParameter.name);
      if (parsedTypeParameter.constraintTypeName) {
        typeParameterConstraints[parsedTypeParameter.name] = parsedTypeParameter.constraintTypeName;
      }
      if (parsedTypeParameter.defaultTypeName) {
        typeParameterDefaults[parsedTypeParameter.name] = parsedTypeParameter.defaultTypeName;
      }
    }
    working = working.slice(closeTypeParameterIndex + 1).trimStart();
  }

  let receiverTypeName: string | undefined;
  const receiverParametersIndex = working.indexOf(".(");
  if (!constructor && receiverParametersIndex > 0) {
    receiverTypeName = working.slice(0, receiverParametersIndex).trim();
    working = working.slice(receiverParametersIndex + 1);
  }

  if (!working.startsWith("(")) {
    return null;
  }

  const closeParenIndex = findMatchingTypeDelimiter(working, 0, "(", ")");
  if (closeParenIndex < 0) {
    return null;
  }
  const afterParameters = working.slice(closeParenIndex + 1).trimStart();
  const arrowLength = afterParameters.startsWith("=>") || afterParameters.startsWith("->") ? 2 : 0;
  if (arrowLength === 0) {
    return null;
  }

  const parameterBody = working.slice(1, closeParenIndex).trim();
  const parameters: FunctionTypeAnnotationParameter[] = [];
  if (parameterBody.length > 0) {
    const parameterParts = splitTopLevelDelimitedTypeText(parameterBody);
    for (let index = 0; index < parameterParts.length; index += 1) {
          const part = parameterParts[index]!;
          let text = part.trim();
          let rest = false;
          if (text.startsWith("...")) {
            rest = true;
            text = text.slice(3).trim();
          }

          const colonIndex = findTopLevelTypeCharacter(text, ":");
          if (colonIndex < 0) {
            parameters.push({
              name: `arg${index + 1}`,
              typeName: text.length > 0 ? text : "unknown",
              ...(rest ? { rest: true as const } : {})
            });
            continue;
          }

          let name = text.slice(0, colonIndex).trim();
          const paramTypeName = text.slice(colonIndex + 1).trim();
          let optional = false;
          if (name.endsWith("?")) {
            optional = true;
            name = name.slice(0, -1).trim();
          }
          parameters.push({
            name: name.length > 0 ? name : `arg${index + 1}`,
            typeName: paramTypeName.length > 0 ? paramTypeName : "unknown",
            ...(optional ? { optional: true as const } : {}),
            ...(rest ? { rest: true as const } : {})
          });
    }
  }

  if (!receiverTypeName && parameters[0]?.name === "this") {
    parameters.shift();
  }

  return {
    ...(receiverTypeName ? { receiverTypeName } : {}),
    parameters,
    returnTypeName: afterParameters.slice(arrowLength).trim(),
    ...(typeParameters.length > 0 ? { typeParameters } : {}),
    ...(Object.keys(typeParameterConstraints).length > 0 ? { typeParameterConstraints } : {}),
    ...(Object.keys(typeParameterDefaults).length > 0 ? { typeParameterDefaults } : {}),
    ...(constructor ? { constructor: true } : {})
  };
}

/**
 * Parses an object type annotation text of the form `{ name: Type; ... }` into
 * a list of member descriptors. Returns null if the text does not look like an
 * object type literal.
 */
export function parseObjectTypeAnnotation(typeName: string): ObjectTypeAnnotationMember[] | null {
  const trimmed = typeName.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  if (findMatchingTypeDelimiter(trimmed, 0, "{", "}") !== trimmed.length - 1) {
    return null;
  }

  const body = trimmed.slice(1, -1).trim();
  if (body.length === 0) {
    return [];
  }

  const members: ObjectTypeAnnotationMember[] = [];
  for (const part of splitTopLevelDelimitedTypeText(body, new Set([",", ";"]))) {
    members.push(parseObjectTypeAnnotationMember(part));
  }
  return members;
}

function parseObjectTypeAnnotationMember(part: string): ObjectTypeAnnotationMember {
  const trimmedPart = part.trim();
  const colonIndex = findTopLevelTypeCharacter(trimmedPart, ":");
    const constructorPrefix = /^new\s*\(/.exec(trimmedPart);
    if (constructorPrefix) {
      const openParenIndex = constructorPrefix[0].length - 1;
      const closeParenIndex = findMatchingTypeDelimiter(trimmedPart, openParenIndex, "(", ")");
      if (closeParenIndex >= 0) {
        const returnTypeSeparator = trimmedPart.slice(closeParenIndex + 1).trimStart();
        if (returnTypeSeparator.startsWith(":")) {
          const parameterText = trimmedPart.slice(openParenIndex, closeParenIndex + 1);
          const returnTypeName = returnTypeSeparator.slice(1).trim();
          return {
            name: "constructor",
            typeName: `${parameterText} => ${returnTypeName}`
          };
        }
      }
    }

    const callSignatureTypeName = functionTypeFromCallSignatureText(trimmedPart);
    if (callSignatureTypeName) {
      return {
        name: "",
        typeName: callSignatureTypeName,
        callSignature: true
      };
    }
    const signatureParenIndex = trimmedPart.indexOf("(");
    if (signatureParenIndex > 0 && (colonIndex < 0 || signatureParenIndex < colonIndex)) {
      const closeParenIndex = findMatchingTypeDelimiter(trimmedPart, signatureParenIndex, "(", ")");
      if (closeParenIndex >= 0) {
        const returnTypeSeparator = trimmedPart.slice(closeParenIndex + 1).trimStart();
        if (returnTypeSeparator.startsWith(":")) {
          let name = trimmedPart.slice(0, signatureParenIndex).trim();
          let optional = false;
          if (name.endsWith("?")) {
            optional = true;
            name = name.slice(0, -1).trim();
          }
          if (name.startsWith("readonly ")) {
            name = name.slice("readonly ".length).trim();
          }
          const parameterText = trimmedPart.slice(signatureParenIndex, closeParenIndex + 1);
          const returnTypeName = returnTypeSeparator.slice(1).trim();
          return {
            name,
            typeName: `${parameterText} => ${returnTypeName}`,
            ...(trimmedPart.slice(0, signatureParenIndex).trim().startsWith("readonly ") ? { readonly: true as const } : {}),
            ...(optional ? { optional: true as const } : {})
          };
        }
      }
    }
    if (colonIndex < 0) {
      return { name: part.trim(), typeName: "unknown" };
    }
    let name = part.slice(0, colonIndex).trim();
    const memberTypeName = part.slice(colonIndex + 1).trim();
    let optional = false;
    let readonly = false;
    if (name.endsWith("?")) {
      optional = true;
      name = name.slice(0, -1).trim();
    }
    if (name.startsWith("readonly ")) {
      readonly = true;
      name = name.slice("readonly ".length).trim();
    }
    if ((name.startsWith('"') && name.endsWith('"')) || (name.startsWith("'") && name.endsWith("'"))) {
      name = name.slice(1, -1);
    }
    return {
      name,
      typeName: memberTypeName.length > 0 ? memberTypeName : "unknown",
      ...(readonly ? { readonly: true as const } : {}),
      ...(optional ? { optional: true as const } : {})
    };
}

function functionTypeFromCallSignatureText(typeName: string): string | null {
  const signatureParenIndex = typeName.indexOf("(");
  const isCallSignature = signatureParenIndex === 0 || typeName.startsWith("<");
  if (signatureParenIndex < 0 || !isCallSignature) {
    return null;
  }
  const closeParenIndex = findMatchingTypeDelimiter(typeName, signatureParenIndex, "(", ")");
  if (closeParenIndex < 0) {
    return null;
  }
  const returnTypeSeparator = typeName.slice(closeParenIndex + 1).trimStart();
  if (!returnTypeSeparator.startsWith(":")) {
    return null;
  }
  const typeParameterText = typeName.slice(0, signatureParenIndex).trim();
  const parameterText = typeName.slice(signatureParenIndex, closeParenIndex + 1);
  const returnTypeName = returnTypeSeparator.slice(1).trim();
  const nestedReturnTypeName = functionTypeFromCallSignatureText(returnTypeName) ?? returnTypeName;
  return `${typeParameterText}${parameterText} => ${nestedReturnTypeName}`;
}

/** Returns true if the type text has a top-level `=>` function arrow. */
export function looksLikeFunctionTypeAnnotation(typeName: string): boolean {
  const arrowStart = findTopLevelTypeCharacter(typeName, "=");
  return arrowStart >= 0 && typeName[arrowStart + 1] === ">";
}

/**
 * Strips trailing `[]` suffixes from a type name text, returning the inner
 * element type name and the array nesting depth. Returns null when the text
 * does not end with `[]`.
 */
export function splitArraySuffixTypeName(typeName: string): ArraySuffixTypeName | null {
  let remaining = typeName.trim();
  let arrayDepth = 0;
  while (remaining.endsWith("[]")) {
    remaining = remaining.slice(0, -2).trim();
    arrayDepth += 1;
  }
  if (arrayDepth === 0 || remaining.length === 0) {
    return null;
  }
  return { elementTypeName: remaining, arrayDepth };
}

/**
 * Parses a `T[K]` indexed-access type name, returning the object and index
 * type name texts. Ignores inner brackets at deeper nesting. Returns null when
 * the text does not look like an indexed-access type.
 */
export function splitIndexedAccessTypeName(typeName: string): { objectTypeName: string; indexTypeName: string } | null {
  const trimmed = typeName.trim();
  if (!trimmed.endsWith("]")) {
    return null;
  }

  let quote: string | null = null;
  let angleDepth = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let index = trimmed.length - 1; index >= 0; index -= 1) {
    const ch = trimmed.charAt(index);
    if (quote) {
      if (ch === quote && !quoteIsEscaped(trimmed, index)) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") angleDepth += 1;
    else if (ch === "<") angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === ")") parenDepth += 1;
    else if (ch === "(") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "}") braceDepth += 1;
    else if (ch === "{") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "]") bracketDepth += 1;
    else if (ch === "[") {
      bracketDepth -= 1;
      if (bracketDepth === 0 && angleDepth === 0 && parenDepth === 0 && braceDepth === 0) {
        const objectTypeName = trimmed.slice(0, index).trim();
        const indexTypeName = trimmed.slice(index + 1, -1).trim();
        if (objectTypeName.length === 0 || indexTypeName.length === 0) {
          return null;
        }
        return { objectTypeName, indexTypeName };
      }
    }
  }
  return null;
}

export function escapeRegexText(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
