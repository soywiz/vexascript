import type { Range, SemanticTokens } from "vscode-languageserver/node.js";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { AnalysisSession } from "../editor/analysisSession";
import { createDocumentSemanticTokens, sliceSemanticTokensByRange } from "../editor/semanticTokens";
import {
  collectDeprecatedSemanticTokenModifiers,
  getDeprecatedSemanticTokenWorkMetrics
} from "../editor/deprecatedSemanticTokens";
import { documentArtifacts, type DocumentRequests } from "./documentArtifacts";

async function deprecatedSemanticTokenModifiers(
  requests: DocumentRequests, doc: TextDocument, session: AnalysisSession
): Promise<Map<string, number>> {
  const { timings } = requests;
  const before = getDeprecatedSemanticTokenWorkMetrics();
  const modifiers = await timings.logOperationTiming("deprecatedSemanticTokenModifiers::collect", () =>
    collectDeprecatedSemanticTokenModifiers({ ...requests.featureContext(doc.uri), session })
  );
  const after = getDeprecatedSemanticTokenWorkMetrics();
  timings.logTiming([
    "deprecatedSemanticTokenModifiers work",
    `members=${after.memberExpressionsVisited - before.memberExpressionsVisited}`,
    `candidates=${after.candidateMemberExpressions - before.candidateMemberExpressions}`,
    `resolutions=${after.uniqueMemberResolutions - before.uniqueMemberResolutions}`,
    `resolutionCacheHits=${after.memberResolutionCacheHits - before.memberResolutionCacheHits}`,
    `declarationNodes=${after.candidateDeclarationNodesVisited - before.candidateDeclarationNodesVisited}`,
    `declarationRootCacheHits=${after.candidateIndexRootCacheHits - before.candidateIndexRootCacheHits}`
  ].join(" "));
  return modifiers;
}

export function semanticTokens(requests: DocumentRequests, doc: TextDocument, range?: Range): Promise<SemanticTokens> | SemanticTokens {
  const name = range ? "textDocument/semanticTokens/range" : "textDocument/semanticTokens/full";
  const { timings } = requests;
  const selection = range ? { range } : {};
  if (!requests.analysisSessions.peekForDocument(doc)) {
    timings.logTiming(`${name} work localSyntaxFastPaths=1 analysisSessionRequests=0`);
    return createDocumentSemanticTokens(doc, selection);
  }

  const cached = documentArtifacts(requests, doc);
  const key = range ? `${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}` : "full";
  const tokens = cached.tokens.get(key);
  const full = range && cached.tokens.get("full");
  timings.logCacheTiming(name, tokens || full ? "hit" : "miss", cached.version);
  if (tokens) return tokens;
  if (full && range) {
    const sliced = full.then(result => sliceSemanticTokensByRange(result, range));
    cached.tokens.set(key, sliced);
    return sliced;
  }

  const promise = timings.logOperationTiming(name, async () => {
    const session = await timings.logOperationTiming(name + "::analysisSession", () =>
      requests.getAnalysisSessionForRequest(name, doc)
    );
    timings.logCacheTiming("deprecatedSemanticTokenModifiers", cached.tokenModifiers ? "hit" : "miss", cached.version);
    const tokenModifiersByRangeKey = await timings.logOperationTiming(name + "::deprecatedSemanticTokenModifiers", () =>
      cached.tokenModifiers ??= deprecatedSemanticTokenModifiers(requests, doc, session)
    );
    return timings.logOperationTiming(name + "::buildTokens", () =>
      createDocumentSemanticTokens(doc, { ...selection, ast: session.ast, analysis: session.analysis, tokenModifiersByRangeKey })
    );
  });
  cached.tokens.set(key, promise);
  return promise;
}
