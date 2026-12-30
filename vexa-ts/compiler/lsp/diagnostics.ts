import type { Diagnostic, WorkspaceDiagnosticReport } from "vscode-languageserver/node.js";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { AnalysisSession } from "../editor/analysisSession";
import { collectDiagnosticsFromSession } from "../editor/diagnostics";
import {
  collectCrossFileMemberDiagnostics,
  getCrossFileMemberDiagnosticWorkMetrics
} from "../editor/memberDiagnostics";
import { collectCrossFileTypeDiagnostics, collectModuleNotFoundDiagnostics } from "../editor/crossFileTypeDiagnostics";
import { documentArtifacts, type DocumentArtifacts, type DocumentDiagnosticReport, type DocumentRequests } from "./documentArtifacts";

function typeDiagnostics(
  requests: DocumentRequests, cached: DocumentArtifacts, doc: TextDocument, session: AnalysisSession
): Promise<Diagnostic[]> {
  const { timings } = requests;
  timings.logCacheTiming("crossFileTypeDiagnostics", cached.typeDiagnostics ? "hit" : "miss", cached.version);
  if (cached.typeDiagnostics) return cached.typeDiagnostics;
  const promise = timings.logOperationTiming("crossFileTypeDiagnostics::collect", () =>
    collectCrossFileTypeDiagnostics({ ...requests.featureContext(doc.uri), session })
  );
  cached.typeDiagnostics = promise;
  return promise;
}

export function documentReport(requests: DocumentRequests, doc: TextDocument): Promise<DocumentDiagnosticReport> {
  const cached = documentArtifacts(requests, doc);
  const name = "textDocument/diagnostic";
  const { timings } = requests;
  timings.logCacheTiming(name, cached.diagnostics ? "hit" : "miss", cached.version);
  if (cached.diagnostics) return cached.diagnostics;
  const promise = timings.logOperationTiming(name, async (): Promise<DocumentDiagnosticReport> => {
    const session = await timings.logOperationTiming(name + "::analysisSession", () =>
      requests.getAnalysisSessionForRequest(name, doc)
    );
    const [missing, types] = await Promise.all([
      timings.logOperationTiming(name + "::moduleNotFoundDiagnostics", () =>
        collectModuleNotFoundDiagnostics({ ...requests.featureContext(doc.uri), session })
      ),
      timings.logOperationTiming(name + "::crossFileTypeDiagnostics", () => typeDiagnostics(requests, cached, doc, session))
    ]);
    const local = timings.logOperationTiming(name + "::localDiagnostics", () =>
      collectDiagnosticsFromSession(session, doc.getText(), offset => doc.positionAt(offset))
    );
    return { kind: "full" as const, items: [...local, ...missing, ...types], resultId: String(cached.version) };
  });
  cached.diagnostics = promise;
  return promise;
}

async function memberDiagnostics(requests: DocumentRequests, doc: TextDocument, session: AnalysisSession): Promise<Diagnostic[]> {
  const { timings } = requests;
  const before = getCrossFileMemberDiagnosticWorkMetrics();
  const diagnostics = await timings.logOperationTiming("workspaceMemberDiagnostics::collect", () =>
    collectCrossFileMemberDiagnostics({ ...requests.featureContext(doc.uri), session })
  );
  const after = getCrossFileMemberDiagnosticWorkMetrics();
  timings.logTiming([
    "workspaceMemberDiagnostics work",
    `members=${after.memberExpressionsVisited - before.memberExpressionsVisited}`,
    `analysisSkips=${after.analyzedMemberSkips - before.analyzedMemberSkips}`,
    `unsupportedReceiverSkips=${after.unsupportedReceiverSkips - before.unsupportedReceiverSkips}`,
    `unknownReceiverSkips=${after.unknownReceiverSkips - before.unknownReceiverSkips}`,
    `unsupportedReceiverChainSkips=${after.unsupportedReceiverChainSkips - before.unsupportedReceiverChainSkips}`,
    `objectTypes=${after.objectTypeResolutions - before.objectTypeResolutions}`,
    `unresolvedObjectTypeSkips=${after.unresolvedObjectTypeSkips - before.unresolvedObjectTypeSkips}`,
    `classes=${after.classResolutions - before.classResolutions}`,
    `membersResolved=${after.memberResolutions - before.memberResolutions}`,
    `extensions=${after.extensionResolutions - before.extensionResolutions}`,
    `diagnostics=${after.diagnostics - before.diagnostics}`
  ].join(" "));
  return diagnostics;
}

async function workspaceDocumentDiagnostics(
  requests: DocumentRequests, cached: DocumentArtifacts, doc: TextDocument
): Promise<Diagnostic[]> {
  const session = await requests.getAnalysisSessionForRequest("workspace/diagnostic", doc);
  const [crossFileDiagnostics, crossFileTypeDiagnostics] = await Promise.all([
    memberDiagnostics(requests, doc, session),
    typeDiagnostics(requests, cached, doc, session)
  ]);
  const sameFileKeys = new Set(
    session.semanticIssues.map((issue) => {
      const token = issue.node.firstToken;
      if (!token) {
        return issue.message;
      }
      return `${token.range.start.line}:${token.range.start.column}:${issue.message}`;
    })
  );
  return [...crossFileDiagnostics, ...crossFileTypeDiagnostics].filter((diagnostic) => {
    const key = `${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.message}`;
    return !sameFileKeys.has(key);
  });
}

export async function workspaceDiagnostics(requests: DocumentRequests, docs: TextDocument[]): Promise<WorkspaceDiagnosticReport> {
  const name = "workspace/diagnostic";
  const { timings } = requests;
  const entries = docs.map(doc => ({ doc, cached: documentArtifacts(requests, doc) }));
  const collect = () => Promise.all(entries.map(async ({ doc, cached }) => {
    const version = cached.version;
    timings.logCacheTiming(name, cached.workspaceDiagnostics ? "hit" : "miss", version);
    const promise = cached.workspaceDiagnostics ?? workspaceDocumentDiagnostics(requests, cached, doc);
    cached.workspaceDiagnostics = promise;
    return {
      kind: "full" as const, items: await promise, uri: doc.uri, version, resultId: String(version)
    };
  }));
  const stale = entries.some(({ cached }) => !cached.workspaceDiagnostics);
  return { items: await (stale ? timings.logOperationTiming(name, collect) : collect()) };
}
