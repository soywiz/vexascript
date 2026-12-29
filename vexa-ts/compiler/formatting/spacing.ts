export interface FormatTokenLegacy {
  type: "identifier" | "number" | "string" | "regexp" | "commentLine" | "commentBlock" | "symbol" | "jsx" | "newline";
  value: string;
}

export type TopLevelLineKindLegacy = "variableDeclaration" | "functionOrClassDeclaration" | "docComment" | "other";
type GenericAngleRoleLegacy = "open" | "close" | "splitClose" | undefined;
interface GenericAngleClassificationLegacy {
  emittedOverrides: Array<string | undefined>;
  roles: Array<GenericAngleRoleLegacy>;
  inside: boolean[];
}

export const INDENT = "  ";
const UNARY_PREFIX_OPERATORS_LEGACY = new Set(["+", "-", "++", "--", "!", "~"]);
const BINARY_OPERATORS_LEGACY = new Set([
  "+", "-", "*", "/", "\\", "%", "**",
  "<<", ">>", ">>>",
  "...", "..<",
  "<", ">", "<=", ">=",
  "==", "!=", "===", "!==",
  "=>", "->",
  "&", "|", "^", "&&", "||",
  "=", "+=", "-=", "*=", "**=", "/=", "%=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||="
  , "??="
  , "??"
]);

const CONTROL_KEYWORDS_WITH_PAREN_LEGACY = new Set(["if", "for", "while", "with", "switch", "catch"]);
// Keywords that may begin a statement inside a block body. When a `{` block opens
// with one of these, it is a statement block rather than a lambda parameter header.
const STATEMENT_LEADING_KEYWORDS_LEGACY = new Set([
  "if", "for", "while", "with", "switch", "catch", "do", "try", "return", "throw",
  "break", "continue", "defer", "let", "var", "val", "const", "function", "fun", "fn", "func", "class",
  "enum", "interface", "type", "async", "sync", "await", "yield", "new", "delete",
  "void", "typeof", "import", "export", "case", "default", "else"
]);
export const VARIABLE_DECLARATION_KEYWORDS_LEGACY = new Set(["let", "var", "val", "const"]);

export function formatTokenAllowsRegExpLiteralLegacy(previousToken: FormatTokenLegacy | undefined): boolean {
  if (!previousToken) {
    return true;
  }
  if (previousToken.type === "identifier") {
    return ["return", "throw", "case", "delete", "void", "typeof", "await", "yield", "in", "instanceof", "new", "else", "do", "of"].includes(previousToken.value);
  }
  if (previousToken.type === "symbol") {
    return new Set([
      "(", "{", "[", ",", ";", ":", "=", "+=", "-=", "*=", "**=", "/=", "%=", "<<=", ">>=", ">>>=",
      "&=", "|=", "^=", "&&=", "||=", "??=", "?", "=>", "->", "||", "&&", "??", "|", "^", "&",
      "==", "!=", "===", "!==", "<", ">", "<=", ">=", "+", "-", "*", "/", "\\", "%", "**", "!", "~", "...", "..<"
    ]).has(previousToken.value);
  }
  return false;
}

function isWordLikeLegacy(token: FormatTokenLegacy | undefined): boolean {
  if (!token) {
    return false;
  }
  return token.type === "identifier" || token.type === "number" || token.type === "string" || token.type === "regexp" || token.type === "jsx";
}

function isMemberOperatorLegacy(token: FormatTokenLegacy | undefined): boolean {
  return token?.type === "symbol" && (token.value === "." || token.value === "?." || token.value === "!.");
}

function isUnaryPrefixLegacy(current: FormatTokenLegacy, previousSignificant: FormatTokenLegacy | undefined): boolean {
  if (current.type !== "symbol" || !UNARY_PREFIX_OPERATORS_LEGACY.has(current.value)) {
    return false;
  }

  if (!previousSignificant) {
    return true;
  }

  if (previousSignificant.type === "symbol") {
    const v = previousSignificant.value;
    if (
      v === "(" || v === "[" || v === "{" || v === "," || v === ";" || v === ":" ||
      BINARY_OPERATORS_LEGACY.has(v)
    ) {
      return true;
    }
  }

  if (previousSignificant.type === "identifier") {
    const keyword = previousSignificant.value;
    if (keyword === "return" || keyword === "case" || keyword === "default" || keyword === "throw") {
      return true;
    }
  }

  return false;
}

function isBinaryOperatorTokenLegacy(current: FormatTokenLegacy, previousSignificant: FormatTokenLegacy | undefined): boolean {
  if (current.type !== "symbol" || !BINARY_OPERATORS_LEGACY.has(current.value)) {
    return false;
  }
  return !isUnaryPrefixLegacy(current, previousSignificant);
}

export function classifyTopLevelLineStartLegacy(token: FormatTokenLegacy): TopLevelLineKindLegacy {
  if (token.type === "commentLine" && token.value.startsWith("///")) {
    return "docComment";
  }
  if (token.type !== "identifier") {
    return "other";
  }

  if (token.value === "let" || token.value === "var" || token.value === "val" || token.value === "const") {
    return "variableDeclaration";
  }

  if (token.value === "fun" || token.value === "fn" || token.value === "func" || token.value === "function" || token.value === "async" || token.value === "sync" || token.value === "class" || token.value === "enum" || token.value === "interface" || token.value === "type") {
    return "functionOrClassDeclaration";
  }

  return "other";
}

export function shouldSpaceBeforeLegacy(
  previous: FormatTokenLegacy | undefined,
  current: FormatTokenLegacy,
  previousSignificant: FormatTokenLegacy | undefined,
  significantBeforePrevious: FormatTokenLegacy | undefined,
  nextToken: FormatTokenLegacy | undefined
): boolean {
  if (!previous) {
    return false;
  }

  if (current.type === "string" && current.value.startsWith("`") && !formatTokenAllowsRegExpLiteralLegacy(previous)) {
    return false;
  }
  if (isMemberOperatorLegacy(previous) || isMemberOperatorLegacy(current)) {
    return false;
  }
  if (current.type === "symbol" && current.value === "*" && previous.type === "identifier" && previous.value === "operator") {
    return false;
  }
  if (current.type === "symbol" && current.value === "*" && previous.type === "identifier" && previous.value === "function") {
    return false;
  }

  if (previous.type === "symbol" && previous.value === "*" && significantBeforePrevious?.type === "identifier" && significantBeforePrevious.value === "function") {
    return false;
  }

  if (
    previous.type === "symbol" &&
    previous.value === "..." &&
    significantBeforePrevious?.type === "symbol" &&
    (significantBeforePrevious.value === "(" || significantBeforePrevious.value === "[" || significantBeforePrevious.value === ",")
  ) {
    return false;
  }

  if (current.type === "symbol" && current.value === "," && previous.type === "symbol" && previous.value === ",") return true;
  if (current.type === "symbol" && (current.value === ")" || current.value === "]" || current.value === "}" || current.value === "," || current.value === ";")) {
    return false;
  }

  if (previous.type === "symbol" && (previous.value === "(" || previous.value === "[" || previous.value === "{")) {
    return false;
  }

  if (current.type === "symbol" && current.value === ":") {
    if (previousSignificant?.type === "symbol" && previousSignificant.value === "?") {
      return true;
    }
    if (significantBeforePrevious?.type === "symbol" && significantBeforePrevious.value === "?") {
      return true;
    }
    if (previousSignificant?.type === "identifier" && (previousSignificant.value === "case" || previousSignificant.value === "default")) {
      return false;
    }
    return false;
  }

  if (current.type === "symbol" && current.value === "?") {
    if (
      previous?.type === "identifier" &&
      nextToken?.type === "symbol" &&
      (nextToken.value === "," || nextToken.value === ")" || nextToken.value === ":")
    ) {
      return false;
    }
    return true;
  }

  if (previous.type === "symbol" && previous.value === "?") {
    return true;
  }

  if (current.type === "symbol" && (current.value === "{" || current.value === "[")) {
    if (previousSignificant?.type === "identifier" && VARIABLE_DECLARATION_KEYWORDS_LEGACY.has(previousSignificant.value)) return true;
    if (current.value === "{") return !!previousSignificant && !(previousSignificant.type === "symbol" && previousSignificant.value === "{");
  }

  if (previous.type === "symbol" && (previous.value === "," || previous.value === ":")) {
    return true;
  }

  if (current.type === "symbol" && current.value === "(") {
    if (previous.type === "symbol" && previous.value === "*" && significantBeforePrevious?.type === "identifier" && significantBeforePrevious.value === "operator") {
      return false;
    }
    return (
      (previous.type === "identifier" && CONTROL_KEYWORDS_WITH_PAREN_LEGACY.has(previous.value)) ||
      (previous.type === "symbol" && isBinaryOperatorTokenLegacy(previous, significantBeforePrevious))
    );
  }

  if (isBinaryOperatorTokenLegacy(current, previousSignificant)) {
    return true;
  }

  if (previous.type === "symbol" && isBinaryOperatorTokenLegacy(previous, significantBeforePrevious)) {
    return true;
  }

  if (previous.type === "symbol" && isUnaryPrefixLegacy(previous, previousSignificant)) {
    return false;
  }

  if (isWordLikeLegacy(previous) && isWordLikeLegacy(current)) {
    return true;
  }

  return false;
}

// Detects whether the block opened by `{` at `openBraceIndex` is a brace lambda
// with an explicit parameter header (e.g. `{ resolve, reject -> ... }`). Returns
// the index of the header-terminating `->` token, or -1 when the block is not a
// parameter-headed lambda. Mirrors the parser's tail-lambda detection: the header
// must start with an identifier and reach a `->` at the brace's own nesting level.
export function lambdaHeaderArrowIndexLegacy(tokens: FormatTokenLegacy[], openBraceIndex: number): number {
  let firstIndex = openBraceIndex + 1;
  while (firstIndex < tokens.length && tokens[firstIndex]?.type === "newline") {
    firstIndex += 1;
  }
  const firstToken = tokens[firstIndex];
  if (firstToken?.type !== "identifier" || STATEMENT_LEADING_KEYWORDS_LEGACY.has(firstToken.value)) {
    return -1;
  }

  let nestedDelimiters = 0;
  for (let index = openBraceIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.type !== "symbol") {
      continue;
    }
    if (token.value === "(" || token.value === "[" || token.value === "{") {
      nestedDelimiters += 1;
      continue;
    }
    if (token.value === ")" || token.value === "]" || token.value === "}") {
      if (nestedDelimiters === 0) {
        return -1;
      }
      nestedDelimiters -= 1;
      continue;
    }
    if (nestedDelimiters === 0) {
      if (token.value === ";") {
        return -1;
      }
      if (token.value === "->") {
        return index;
      }
    }
  }
  return -1;
}

export function nextNonNewlineTokenLegacy(tokens: FormatTokenLegacy[], index: number): FormatTokenLegacy | undefined {
  for (let i = index + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) {
      continue;
    }
    if (token.type !== "newline") {
      return token;
    }
  }
  return undefined;
}

function previousNonTriviaTokenLegacy(tokens: FormatTokenLegacy[], index: number): FormatTokenLegacy | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    if (!token) {
      continue;
    }
    if (token.type !== "newline" && token.type !== "commentLine" && token.type !== "commentBlock") {
      return token;
    }
  }
  return undefined;
}

function isFQNameStartTokenLegacy(token: FormatTokenLegacy | undefined): boolean {
  return !!token && token.type === "identifier";
}

function isFQNameContinuationTokenLegacy(token: FormatTokenLegacy | undefined, expectIdentifier: boolean): boolean {
  if (!token) {
    return false;
  }
  if (expectIdentifier) {
    return token.type === "identifier";
  }
  return token.type === "symbol" && token.value === ".";
}

export function genericCloseCountLegacy(symbol: string, pendingGenericDepth: number): number {
  if (symbol === ">" || symbol === ">=") {
    return Math.min(1, pendingGenericDepth);
  }
  if (symbol === ">>" || symbol === ">>=") {
    return Math.min(2, pendingGenericDepth);
  }
  if (symbol === ">>>" || symbol === ">>>=") {
    return Math.min(3, pendingGenericDepth);
  }
  return 0;
}

export function detectGenericAngleRolesLegacy(tokens: FormatTokenLegacy[]): GenericAngleClassificationLegacy {
  const emittedOverrides: Array<string | undefined> = new Array(tokens.length).fill(undefined);
  const roles: Array<GenericAngleRoleLegacy> = new Array(tokens.length).fill(undefined);
  const inside = new Array(tokens.length).fill(false);

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.type !== "symbol" || token.value !== "<" || inside[index]) {
      continue;
    }

    const previous = previousNonTriviaTokenLegacy(tokens, index);
    const next = nextNonNewlineTokenLegacy(tokens, index);
    if (previous?.type !== "identifier" || !isFQNameStartTokenLegacy(next)) {
      continue;
    }

    let cursor = index + 1;
    let pendingGenericDepth = 1;
    let expectIdentifier = true;
    let valid = true;
    const visitedIndexes: number[] = [index];
    let endIndex = -1;

    while (cursor < tokens.length) {
      const current = tokens[cursor];
      visitedIndexes.push(cursor);
      cursor += 1;

      if (!current || current.type === "commentLine" || current.type === "commentBlock") {
        continue;
      }
      if (current.type === "newline") {
        break;
      }
      if (expectIdentifier) {
        if (current.type === "symbol" && current.value === ">") {
          pendingGenericDepth -= 1;
          roles[cursor - 1] = "close";
          expectIdentifier = false;
          if (pendingGenericDepth === 0) {
            endIndex = cursor - 1;
            break;
          }
          continue;
        }
        const immediateCloseCount = current.type === "symbol" ? genericCloseCountLegacy(current.value, pendingGenericDepth) : 0;
        if (immediateCloseCount > 0) {
          const suffix = current.value.slice(immediateCloseCount);
          if (suffix.length > 0) {
            emittedOverrides[cursor - 1] = `${">".repeat(immediateCloseCount)} ${suffix}`;
          }
          const closeCount = immediateCloseCount;
          pendingGenericDepth -= closeCount;
          roles[cursor - 1] = "splitClose";
          expectIdentifier = false;
          if (pendingGenericDepth === 0) {
            endIndex = cursor - 1;
            break;
          }
          continue;
        }
        if (!isFQNameContinuationTokenLegacy(current, true)) {
          valid = false;
          break;
        }
        expectIdentifier = false;
        continue;
      }

      if (current.type === "symbol" && current.value === ".") {
        expectIdentifier = true;
        continue;
      }
        if (current.type === "symbol" && current.value === "<") {
          const nestedNext = nextNonNewlineTokenLegacy(tokens, cursor - 1);
          if (!isFQNameStartTokenLegacy(nestedNext)) {
            valid = false;
            break;
          }
          pendingGenericDepth += 1;
          roles[cursor - 1] = "open";
          expectIdentifier = true;
          continue;
      }
      const closeCount = current.type === "symbol" ? genericCloseCountLegacy(current.value, pendingGenericDepth) : 0;
      if (closeCount > 0) {
        const suffix = current.value.slice(closeCount);
        if (suffix.length > 0) {
          emittedOverrides[cursor - 1] = `${">".repeat(closeCount)} ${suffix}`;
        }
        pendingGenericDepth -= closeCount;
        roles[cursor - 1] = closeCount === 1 && current.value === ">" ? "close" : "splitClose";
        if (pendingGenericDepth === 0) {
          endIndex = cursor - 1;
          break;
        }
        continue;
      }

      valid = false;
      break;
    }

    const tokenAfterSequence = endIndex >= 0 ? nextNonNewlineTokenLegacy(tokens, endIndex) : undefined;
    const hasTrailingSuffix = endIndex >= 0 && !!emittedOverrides[endIndex];
    if (!valid || pendingGenericDepth !== 0 || (!hasTrailingSuffix && isWordLikeLegacy(tokenAfterSequence))) {
      for (let reset = index; reset < cursor; reset += 1) {
        if (roles[reset] === "open" || roles[reset] === "close" || roles[reset] === "splitClose") {
          roles[reset] = undefined;
        }
      }
      continue;
    }

    roles[index] = "open";
    for (const visitedIndex of visitedIndexes) {
      inside[visitedIndex] = true;
    }
  }

  return { emittedOverrides, roles, inside };
}
