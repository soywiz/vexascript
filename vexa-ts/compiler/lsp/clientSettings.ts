import type { Connection } from "vscode-languageserver/node.js";

interface InitializationOptions {
  enableReferenceCodeLens?: boolean;
  enableInlayHintsParameters?: boolean;
  enableInlayHintsTypes?: boolean;
  enableLspTimings?: boolean;
  enableLspTimingCacheEvents?: boolean;
}

export class ClientSettings {
  referenceCodeLens = false;
  inlayParameters = false;
  inlayTypes = false;
  timings = false;
  timingCacheEvents = false;
  private configurationID = 0;

  apply(options?: InitializationOptions): void {
    this.referenceCodeLens = options?.enableReferenceCodeLens === true;
    this.inlayParameters = options?.enableInlayHintsParameters !== false;
    this.inlayTypes = options?.enableInlayHintsTypes !== false;
    this.timings = options?.enableLspTimings === true;
    this.timingCacheEvents = this.timings && options?.enableLspTimingCacheEvents === true;
  }

  async requestConfiguration(connection: Connection): Promise<void> {
    const id = ++this.configurationID;
    const config = await connection.workspace.getConfiguration("vexa");
    if (id !== this.configurationID) return;

    const { inlayParameters, inlayTypes, referenceCodeLens } = this;
    this.apply({
      enableInlayHintsParameters: config?.inlayHints?.parameters,
      enableInlayHintsTypes: config?.inlayHints?.types,
      enableReferenceCodeLens: config?.referenceCodeLens?.enabled,
      enableLspTimings: config?.lsp?.timings?.enabled,
      enableLspTimingCacheEvents: config?.lsp?.timings?.cacheEvents?.enabled
    });
    if (this.inlayParameters !== inlayParameters || this.inlayTypes !== inlayTypes) {
      connection.languages.inlayHint.refresh();
    }
    if (this.referenceCodeLens !== referenceCodeLens) {
      connection.sendRequest("workspace/codeLens/refresh");
    }
  }
}
