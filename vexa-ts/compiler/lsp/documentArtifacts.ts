import type { CodeAction, Diagnostic, SemanticTokens } from "vscode-languageserver/node.js";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { AnalysisSession, AnalysisSessionCache } from "../editor/analysisSession";
import type { ResolveContext } from "../editor/crossFileContext";
import type { CanonicalSyntax } from "compiler/project/canonicalSyntax";
import type { Timings } from "./timings";

export interface FeatureContext extends Omit<ResolveContext, "session" | "line" | "character"> {
  canonicalSyntax?: CanonicalSyntax;
}

export interface DocumentRequests {
  analysisSessions: AnalysisSessionCache;
  artifacts: Map<string, DocumentArtifacts>;
  timings: Timings;
  featureContext(uri: string): FeatureContext;
  getAnalysisSessionForRequest(name: string, document: TextDocument): Promise<AnalysisSession>;
}

export interface DocumentDiagnosticReport {
  kind: "full";
  items: Diagnostic[];
  resultId: string;
}

export interface DocumentArtifacts {
  version: number;
  diagnostics?: Promise<DocumentDiagnosticReport>;
  workspaceDiagnostics?: Promise<Diagnostic[]>;
  typeDiagnostics?: Promise<Diagnostic[]>;
  tokenModifiers?: Promise<Map<string, number>>;
  tokens: Map<string, Promise<SemanticTokens>>;
  codeActions: Map<string, Promise<CodeAction[]>>;
}

// Capture this entry before awaiting analysis. Invalidating a dependency can
// replace it even when the importing document's version has not changed.
export function documentArtifacts({ artifacts }: DocumentRequests, doc: TextDocument): DocumentArtifacts {
  const cached = artifacts.get(doc.uri);
  if (cached?.version === doc.version) return cached;
  const entry = { version: doc.version, tokens: new Map(), codeActions: new Map() };
  artifacts.set(doc.uri, entry);
  return entry;
}
