import type { Program } from "compiler/syntax/ast";
import { Parser, type ParseIssue, type ParserOptions } from "compiler/syntax/parser";
import { TokenizeError, tokenize } from "compiler/lexer/tokenizer";
import { ListReader } from "compiler/utils/ListReader";

export interface ParseArtifacts {
  ast: Program | null;
  parserIssues: ParseIssue[];
  tokenizeError: TokenizeError | null;
  fatalError: string | null;
  language: "vexascript" | "typescript";
}

export interface ParsedSource {
  source: string;
  artifacts: ParseArtifacts;
}

export function parseSource(source: string, options: ParserOptions = {}): ParseArtifacts {
  const language: ParseArtifacts["language"] = options.language === "typescript" ? "typescript" : "vexascript";
  try {
    // VexaScript always supports embedded XML; TypeScript opts in via `jsx`.
    const jsxEnabled = options.language !== "typescript" ? true : (options.jsx ?? false);
    const tokens = tokenize(source, {
      jsx: jsxEnabled,
      ...(options.language ? { language: options.language } : {})
    });
    const parser = new Parser(new ListReader(tokens), options);
    const ast = parser.parseFile();
    return { ast, parserIssues: parser.errors, tokenizeError: null, fatalError: null, language };
  } catch (error) {
    if (error instanceof TokenizeError) {
      return { ast: null, parserIssues: [], tokenizeError: error, fatalError: null, language };
    }

    return {
      ast: null,
      parserIssues: [],
      tokenizeError: null,
      fatalError: error instanceof Error ? error.message : String(error),
      language
    };
  }
}
