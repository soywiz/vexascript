import { SYNTAX_TARGETS, type SyntaxTarget } from "../compiler/syntax/syntaxTargets";
import { renderSyntaxForCli } from "./io";

function resolveSyntaxTarget(opts: {
  target?: string;
  monaco?: boolean;
  monacoLanguage?: boolean;
  monacoConfiguration?: boolean;
  vscode?: boolean;
  vscodeGrammar?: boolean;
  vscodeConfiguration?: boolean;
  codemirror?: boolean;
  textmate?: boolean;
}): SyntaxTarget {
  const requestedTargets = [
    opts.monaco === true ? "monaco" : undefined,
    opts.monacoLanguage === true ? "monaco-language" : undefined,
    opts.monacoConfiguration === true ? "monaco-configuration" : undefined,
    opts.vscode === true ? "vscode-grammar" : undefined,
    opts.vscodeGrammar === true ? "vscode-grammar" : undefined,
    opts.vscodeConfiguration === true ? "vscode-configuration" : undefined,
    opts.codemirror === true ? "codemirror-legacy" : undefined,
    opts.textmate === true ? "textmate" : undefined,
    opts.target,
  ].filter((target): target is string => target !== undefined);

  if (requestedTargets.length === 0) {
    return "monaco";
  }
  if (requestedTargets.length > 1) {
    throw new Error(`Syntax output expects exactly one target. Supported targets: ${SYNTAX_TARGETS.join(", ")}`);
  }

  const requestedTarget = requestedTargets[0];
  if (SYNTAX_TARGETS.includes(requestedTarget as SyntaxTarget)) {
    return requestedTarget as SyntaxTarget;
  }

  throw new Error(`Unsupported syntax target "${requestedTarget}". Supported targets: ${SYNTAX_TARGETS.join(", ")}`);
}

export async function printSyntax(opts: {
  target?: string;
  monaco?: boolean;
  monacoLanguage?: boolean;
  monacoConfiguration?: boolean;
  vscode?: boolean;
  vscodeGrammar?: boolean;
  vscodeConfiguration?: boolean;
  codemirror?: boolean;
  textmate?: boolean;
}): Promise<void> {
  console.log(await renderSyntaxForCli(resolveSyntaxTarget(opts)));
}
