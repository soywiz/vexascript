import { type FormatTokenLegacy, INDENT, nextNonNewlineTokenLegacy } from "./spacing";

const IMPORT_PRINT_WIDTH = 80;

export function namedImport(prefix: string, items: string[], suffix: string): string {
  if (!items.length) return prefix + "{}" + suffix;
  const line = prefix + "{ " + items.join(", ") + " }" + suffix;
  if (line.length <= IMPORT_PRINT_WIDTH) return line;
  return prefix + "{\n" + INDENT + items.join(",\n" + INDENT) + ",\n}" + suffix;
}

interface CollectedImportStatementLegacy {
  stmt: FormatTokenLegacy[];
  hasSemicolon: boolean;
  endIndex: number;
}

export function isImportStatementStartLegacy(tokens: FormatTokenLegacy[], index: number): boolean {
  const token = tokens[index];
  if (!token || token.type !== "identifier" || token.value !== "import") {
    return false;
  }
  const next = nextNonNewlineTokenLegacy(tokens, index);
  if (!next) {
    return false;
  }
  // `import.meta` and dynamic `import(...)` are expressions, not import statements.
  if (next.type === "symbol" && (next.value === "." || next.value === "(")) {
    return false;
  }
  return true;
}

function collectImportStatementLegacy(tokens: FormatTokenLegacy[], start: number): CollectedImportStatementLegacy | null {
  const stmt: FormatTokenLegacy[] = [];
  let specifierIndex = -1;
  let cursor = start;
  while (cursor < tokens.length) {
    const token = tokens[cursor];
    if (!token) {
      cursor += 1;
      continue;
    }
    if (token.type === "newline") {
      cursor += 1;
      continue;
    }
    // Comments inside an import statement are rare; fall back to generic formatting
    // so their content is preserved rather than dropped.
    if (token.type === "commentLine" || token.type === "commentBlock") {
      return null;
    }
    if (token.type === "string") {
      stmt.push(token);
      specifierIndex = cursor;
      break;
    }
    // A terminator before the module specifier means this is not a well-formed import.
    if (token.type === "symbol" && token.value === ";") {
      return null;
    }
    stmt.push(token);
    cursor += 1;
  }

  if (specifierIndex < 0) {
    return null;
  }

  let endIndex = specifierIndex;
  let hasSemicolon = false;
  for (let look = specifierIndex + 1; look < tokens.length; look += 1) {
    const token = tokens[look];
    if (!token) {
      continue;
    }
    if (token.type === "newline") {
      break;
    }
    if (token.type === "symbol" && token.value === ";") {
      hasSemicolon = true;
      endIndex = look;
    }
    break;
  }

  return { stmt, hasSemicolon, endIndex };
}

function renderImportItemLegacy(itemTokens: FormatTokenLegacy[]): string {
  let text: string = "";
  let sawOperatorKeyword = false;
  for (let index = 0; index < itemTokens.length; index += 1) {
    const token = itemTokens[index];
    if (!token) {
      continue;
    }
    if (text === "") {
      text += token.value;
    } else if (sawOperatorKeyword) {
      // Operator names such as `operator+` keep their symbols attached.
      text += token.value;
    } else {
      text += ` ${token.value}`;
    }
    if (token.type === "identifier" && token.value === "operator") {
      sawOperatorKeyword = true;
    }
  }
  return text;
}

function renderImportClauseOutsideLegacy(tokens: FormatTokenLegacy[]): string {
  let out = "";
  for (const token of tokens) {
    if (token.type === "symbol" && token.value === ",") {
      out = `${out.replace(/\s+$/g, "")}, `;
      continue;
    }
    if (out === "" || out.endsWith(" ")) {
      out += token.value;
    } else {
      out += ` ${token.value}`;
    }
  }
  return out;
}

function splitImportNamedItemsLegacy(innerTokens: FormatTokenLegacy[]): FormatTokenLegacy[][] {
  const items: FormatTokenLegacy[][] = [];
  let current: FormatTokenLegacy[] = [];
  for (const token of innerTokens) {
    if (token.type === "symbol" && token.value === ",") {
      if (current.length > 0) {
        items.push(current);
      }
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) {
    items.push(current);
  }
  return items;
}

function formatImportStatementTextLegacy(collected: CollectedImportStatementLegacy): string {
  const { stmt, hasSemicolon } = collected;
  const semicolon = hasSemicolon ? ";" : "";
  const specifier = stmt[stmt.length - 1];
  if (!specifier) {
    return "";
  }

  let clauseStartIndex = 1;
  const second = stmt[1];
  const isType =
    !!second &&
    second.type === "identifier" &&
    second.value === "type" &&
    !(stmt[2]?.type === "identifier" && stmt[2].value === "from");
  if (isType) {
    clauseStartIndex = 2;
  }
  const typePrefix = isType ? "type " : "";

  let fromIndex = -1;
  for (let index = clauseStartIndex; index < stmt.length - 1; index += 1) {
    const token = stmt[index];
    if (token && token.type === "identifier" && token.value === "from") {
      fromIndex = index;
      break;
    }
  }

  // Side-effect import: `import "module"`.
  if (fromIndex < 0) {
    return `import ${specifier.value}${semicolon}`;
  }

  const clauseTokens = stmt.slice(clauseStartIndex, fromIndex);
  let braceOpen = -1;
  let braceClose = -1;
  for (let index = 0; index < clauseTokens.length; index += 1) {
    const token = clauseTokens[index];
    if (token && token.type === "symbol" && token.value === "{") {
      braceOpen = index;
      break;
    }
  }
  if (braceOpen >= 0) {
    let depth = 0;
    for (let index = braceOpen; index < clauseTokens.length; index += 1) {
      const token = clauseTokens[index];
      if (token && token.type === "symbol" && token.value === "{") {
        depth += 1;
      } else if (token && token.type === "symbol" && token.value === "}") {
        depth -= 1;
        if (depth === 0) {
          braceClose = index;
          break;
        }
      }
    }
  }

  if (braceOpen < 0 || braceClose < 0) {
    // No named imports (default and/or namespace only): always a single line.
    const clause = renderImportClauseOutsideLegacy(clauseTokens);
    return `import ${typePrefix}${clause} from ${specifier.value}${semicolon}`;
  }

  const beforeBrace = clauseTokens.slice(0, braceOpen);
  const innerTokens = clauseTokens.slice(braceOpen + 1, braceClose);
  const afterBrace = clauseTokens.slice(braceClose + 1);
  const items = splitImportNamedItemsLegacy(innerTokens).map(renderImportItemLegacy);
  const beforeText = renderImportClauseOutsideLegacy(beforeBrace);
  const afterText = renderImportClauseOutsideLegacy(afterBrace);
  const prefix = `import ${typePrefix}${beforeText}`;
  const suffix = `${afterText ? ` ${afterText}` : ""} from ${specifier.value}${semicolon}`;
  return namedImport(prefix, items, suffix);
}

interface FormattedImportBlockLegacy {
  text: string;
  count: number;
  endIndex: number;
}

export function formatImportBlockLegacy(tokens: FormatTokenLegacy[], start: number): FormattedImportBlockLegacy | null {
  const lines: string[] = [];
  let cursor = start;
  while (cursor < tokens.length && isImportStatementStartLegacy(tokens, cursor)) {
    const collected = collectImportStatementLegacy(tokens, cursor);
    if (!collected) {
      break;
    }
    lines.push(formatImportStatementTextLegacy(collected));
    cursor = collected.endIndex + 1;
    // Collapse any blank lines between consecutive imports so the group stays together.
    while (cursor < tokens.length && tokens[cursor]?.type === "newline") {
      cursor += 1;
    }
  }

  if (lines.length === 0) {
    return null;
  }
  return { text: lines.join("\n"), count: lines.length, endIndex: cursor };
}
