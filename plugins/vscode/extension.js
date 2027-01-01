const path = require("node:path");
const { commands, languages, Location, Position, Range, Selection, Uri, workspace, window } = require("vscode");
const { LanguageClient } = require("vscode-languageclient/node");
const { startServer } = require("./server.js");
const { registerTestExplorer } = require("./testExplorer.js");
const { referenceProgress } = require("./referenceProgress.js");

const SELECT_CODE_ACTION_RANGE_COMMAND = "vexa.selectCodeActionRange";
const REFRESH_DIAGNOSTICS_COMMAND = "vexa.refreshDiagnostics";
const {
  shouldRetriggerParameterHints,
  shouldRetriggerParameterHintsForSelectionChange,
  selectionStateFromEvent
} = require("./parameterHints.js");
const {
  shouldTriggerValueSuggestions,
  shouldKeepValueSuggestions,
  shouldTriggerMemberSuggestions
} = require("./suggestTrigger.js");
const {
  collectDeprecatedDiagnosticRanges
} = require("./deprecatedDecorations.js");
const {
  currentAutoAwaitDecorations
} = require("./autoAwaitDecorations.js");
const {
  findConfigSchemaDefinition
} = require("./jsonSchemaDefinition.js");
const {
  registerDependencyRefreshOnFocus
} = require("./dependencyRefresh.js");

/** @type {LanguageClient | undefined} */
let client;

function activate(context) {
  const outputChannel = window.createOutputChannel("VexaScript LSP");
  context.subscriptions.push(outputChannel);

  context.subscriptions.push(
    commands.registerCommand("vexa.showReferences", (uri, position, locations) => {
      const targetUri = typeof uri === "string" ? Uri.parse(uri) : uri;
      const targetPosition = new Position(position.line, position.character);
      const targetLocations = (locations ?? []).map((location) =>
        new Location(
          typeof location.uri === "string" ? Uri.parse(location.uri) : location.uri,
          new Range(
            new Position(location.range.start.line, location.range.start.character),
            new Position(location.range.end.line, location.range.end.character)
          )
        )
      );
      return commands.executeCommand(
        "editor.action.showReferences",
        targetUri,
        targetPosition,
        targetLocations
      );
    })
  );

  registerVexaConfigDefinitionProvider(context);

  context.subscriptions.push(
    commands.registerCommand(SELECT_CODE_ACTION_RANGE_COMMAND, async (uri, range) => {
      const editor = window.activeTextEditor;
      if (!editor || !range) {
        return;
      }
      const targetUri = typeof uri === "string" ? Uri.parse(uri) : uri;
      if (editor.document.uri.toString() !== targetUri.toString()) {
        return;
      }
      const selectionRange = new Range(
        new Position(range.start.line, range.start.character),
        new Position(range.end.line, range.end.character)
      );
      editor.selection = new Selection(selectionRange.start, selectionRange.end);
      editor.revealRange(selectionRange);
    })
  );

  let activeBackend;
  const serverOptions = async () => {
    const { child, backend } = await startServer({
      extensionPath: context.extensionPath,
      backend: workspace.getConfiguration("vexa").get("lsp.backend", "go"),
      log: (message) => outputChannel.appendLine(message)
    });
    activeBackend = backend;
    return child;
  };

  const clientOptions = {
    middleware: { provideReferences: referenceProgress(window) },
    documentSelector: [
      { scheme: "file", language: "vexa" },
      { scheme: "file", pattern: "**/*.vx" }
    ],
    outputChannel,
    traceOutputChannel: outputChannel,
    synchronize: {
      fileEvents: [
        workspace.createFileSystemWatcher("**/*.{vx,ts,tsx,mts,cts,json}"),
        workspace.createFileSystemWatcher("**/{package.json,package-lock.json,pnpm-lock.yaml,yarn.lock,bun.lock,bun.lockb}")
      ],
      // Changing the backend restarts the client. Only send live settings
      // to the running server so a restart never notifies a stopped client.
      configurationSection: ["vexa.inlayHints", "vexa.referenceCodeLens", "vexa.lsp.timings"]
    },
    initializationOptions() {
      const config = workspace.getConfiguration("vexa");
      return {
        workspaceFileWatcher: true,
        enableReferenceCodeLens: config.get("referenceCodeLens.enabled", false),
        enableInlayHintsParameters: config.get("inlayHints.parameters", true),
        enableInlayHintsTypes: config.get("inlayHints.types", true),
        enableLspTimings: config.get("lsp.timings.enabled", false),
        enableLspTimingCacheEvents: config.get("lsp.timings.cacheEvents.enabled", false)
      };
    }
  };

  client = new LanguageClient(
    "vexa-lsp",
    "VexaScript Language Server",
    serverOptions,
    clientOptions
  );

  const ready = client.start();
  let switching = ready;
  context.subscriptions.push(workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("vexa.lsp.backend")) {
      switching = switching.then(() => client.restart()).catch((error) => {
        outputChannel.appendLine("Could not switch language servers. " + error.message);
      });
    }
  }));

  context.subscriptions.push(
    registerDependencyRefreshOnFocus(window, client, ready, REFRESH_DIAGNOSTICS_COMMAND)
  );
  registerVexaTagAutoClosing(context, client, ready);
  registerAutoAwaitGutterIcons(context, client, ready);
  registerDeprecatedDiagnosticDecorations(context);
  const vscode = require("vscode");
  const explorer = registerTestExplorer(vscode, context, () => activeBackend ?? workspace.getConfiguration("vexa").get("lsp.backend", "go"));
  return {
    get backend() { return activeBackend; },
    ...(context.extensionMode === vscode.ExtensionMode.Test ? { explorer } : {})
  };
}

/**
 * VS Code only requests standard on-type formatting when editor.formatOnType is
 * enabled. Tag closing is an editing aid rather than formatting, so mirror the
 * shared LSP decision for users who keep that setting disabled.
 */
function registerVexaTagAutoClosing(context, client, ready) {
  context.subscriptions.push(
    workspace.onDidChangeTextDocument(async (event) => {
      const document = event.document;
      if (document.languageId !== "vexa" && !document.uri.fsPath.endsWith(".vx")) {
        return;
      }
      if (workspace.getConfiguration("editor", document.uri).get("formatOnType") === true) {
        return;
      }
      const change = event.contentChanges.find((entry) =>
        entry.text.endsWith(">") && !entry.text.startsWith("</") && entry.rangeLength === 0
      );
      if (!change || change.range.start.line !== change.range.end.line || change.text.includes("\n")) {
        return;
      }
      const editor = window.visibleTextEditors.find((candidate) => candidate.document.uri.toString() === document.uri.toString());
      if (!editor) {
        return;
      }

      const version = document.version;
      const position = new Position(
        change.range.start.line,
        change.range.start.character + change.text.length
      );
      try {
        await ready;
        const edits = await client.sendRequest("vexa/onTypeFormatting", {
          textDocument: { uri: document.uri.toString() },
          position: { line: position.line, character: position.character },
          ch: ">",
          text: document.getText()
        });
        if (document.version !== version || !Array.isArray(edits)) {
          return;
        }
        const originalSelections = editor.selections;
        const applied = await editor.edit((builder) => {
          for (const edit of edits) {
            if (!edit?.range || edit.range.start.line !== edit.range.end.line
              || edit.range.start.character !== edit.range.end.character) {
              continue;
            }
            builder.insert(
              new Position(edit.range.start.line, edit.range.start.character),
              edit.newText
            );
          }
        });
        if (applied) {
          editor.selections = originalSelections;
        }
      } catch {
        // The regular LSP on-type path remains available when this fallback races
        // with shutdown or a document version change.
      }
    })
  );
}

function registerVexaConfigDefinitionProvider(context) {
  const schemaUri = Uri.file(path.resolve(
    context.extensionPath,
    "schemas",
    "vexascript.schema.json"
  ));

  context.subscriptions.push(languages.registerDefinitionProvider(
    { scheme: "file", pattern: "**/vexascript.json" },
    {
      async provideDefinition(document, position) {
        const schemaDocument = await workspace.openTextDocument(schemaUri);
        const definition = findConfigSchemaDefinition(
          document.getText(),
          document.offsetAt(position),
          schemaDocument.getText()
        );
        if (!definition) {
          return undefined;
        }
        return new Location(schemaUri, new Range(
          schemaDocument.positionAt(definition.range.start),
          schemaDocument.positionAt(definition.range.end)
        ));
      }
    }
  ));
}

/**
 * Renders gutter icons on the lines that contain an `await` — explicit awaits in async/sync
 * functions and the implicit awaits the compiler inserts inside `sync` functions (similar to
 * Kotlin's suspend-call markers). The line list comes from the custom `vexa/autoAwaitDecorations`
 * LSP request.
 */
function registerAutoAwaitGutterIcons(context, client, ready) {
  const decorationType = window.createTextEditorDecorationType({
    gutterIconPath: path.join(context.extensionPath, "icons", "auto-await.svg"),
    gutterIconSize: "contain"
  });
  context.subscriptions.push(decorationType);

  let pending;
  let parameterHintsPending;
  let parameterHintsRetryPending;
  let parameterHintsArmed = false;
  let lastParameterHintsSelection;
  let valueSuggestionsPending;
  let valueSuggestionsRetryPending;
  let valueSuggestionsArmed = false;
  const isVexaScript = (document) =>
    document && (document.languageId === "vexa" || document.uri.fsPath.endsWith(".vx"));

  context.subscriptions.push(client.onNotification(
    "vexa/autoAwaitDecorations/refresh",
    ({ uri }) => {
      const editor = window.visibleTextEditors.find(
        (candidate) => candidate.document.uri.toString() === uri
      );
      if (editor) {
        void updateEditor(editor);
      }
    }
  ));

  function scheduleParameterHints(editor, reason = "typing") {
    const selectionState = editor && editor.selection
      ? {
          line: editor.selection.active.line,
          character: editor.selection.active.character
        }
      : undefined;
    parameterHintsArmed = true;
    lastParameterHintsSelection = selectionState;
    if (parameterHintsPending) {
      clearTimeout(parameterHintsPending);
    }
    if (parameterHintsRetryPending) {
      clearTimeout(parameterHintsRetryPending);
    }
    parameterHintsPending = setTimeout(() => {
      parameterHintsPending = undefined;
      commands.executeCommand("editor.action.triggerParameterHints");
    }, 25);
    parameterHintsRetryPending = setTimeout(() => {
      parameterHintsRetryPending = undefined;
      commands.executeCommand("editor.action.triggerParameterHints");
    }, 90);
  }

  function scheduleValueSuggestions() {
    valueSuggestionsArmed = true;
    if (valueSuggestionsPending) {
      clearTimeout(valueSuggestionsPending);
    }
    if (valueSuggestionsRetryPending) {
      clearTimeout(valueSuggestionsRetryPending);
    }
    valueSuggestionsPending = setTimeout(() => {
      valueSuggestionsPending = undefined;
      commands.executeCommand("editor.action.triggerSuggest");
    }, 25);
    valueSuggestionsRetryPending = setTimeout(() => {
      valueSuggestionsRetryPending = undefined;
      commands.executeCommand("editor.action.triggerSuggest");
    }, 90);
  }

  function linePrefixAfterChange(document, change) {
    if (!change || !change.range || typeof change.text !== "string") {
      return undefined;
    }
    if (change.text.includes("\n") || change.text.includes("\r")) {
      return undefined;
    }
    const line = change.range.start.line;
    const character = change.range.start.character + change.text.length;
    if (line < 0 || line >= document.lineCount) {
      return undefined;
    }
    return document.lineAt(line).text.slice(0, character);
  }

  async function updateEditor(editor) {
    if (!editor || !isVexaScript(editor.document)) {
      return;
    }
    const requestedVersion = editor.document.version;
    try {
      const decorations = await client.sendRequest("vexa/autoAwaitDecorations", {
        textDocument: { uri: editor.document.uri.toString() }
      });
      const currentDecorations = currentAutoAwaitDecorations(
        decorations,
        requestedVersion,
        editor.document.version
      );
      if (!currentDecorations) {
        return;
      }
      const ranges = currentDecorations.map(
        (decoration) =>
          new Range(
            new Position(decoration.range.start.line, decoration.range.start.character),
            new Position(decoration.range.end.line, decoration.range.end.character)
          )
      );
      editor.setDecorations(decorationType, ranges);
    } catch {
      // The server may not be ready yet; the next document/editor change re-triggers the update.
    }
  }

  function scheduleUpdate(editor) {
    if (pending) {
      clearTimeout(pending);
    }
    pending = setTimeout(() => updateEditor(editor), 150);
  }

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor((editor) => updateEditor(editor)),
    workspace.onDidChangeTextDocument((event) => {
      const editor = window.activeTextEditor;
      if (editor && event.document === editor.document) {
        scheduleUpdate(editor);
        if (shouldRetriggerParameterHints(event.contentChanges)) {
          scheduleParameterHints(editor, "typing");
        }
        const linePrefix = linePrefixAfterChange(event.document, event.contentChanges[0]);
        if (shouldTriggerMemberSuggestions(
          event.contentChanges,
          linePrefix
        )) {
          scheduleValueSuggestions();
        } else if (shouldTriggerValueSuggestions(event.contentChanges)) {
          scheduleValueSuggestions();
        } else if (shouldKeepValueSuggestions(event.contentChanges, { valueSuggestionsArmed })) {
          scheduleValueSuggestions();
        }
      }
    }),
    window.onDidChangeTextEditorSelection((event) => {
      const editor = window.activeTextEditor;
      if (!editor || event.textEditor !== editor || !isVexaScript(editor.document)) {
        parameterHintsArmed = false;
        lastParameterHintsSelection = undefined;
        valueSuggestionsArmed = false;
        return;
      }
      const selectionState = selectionStateFromEvent(event);
      if (!selectionState) {
        parameterHintsArmed = false;
        lastParameterHintsSelection = undefined;
        valueSuggestionsArmed = false;
        return;
      }
      if (shouldRetriggerParameterHintsForSelectionChange(event, {
        parameterHintsArmed,
        lastSelection: lastParameterHintsSelection
      })) {
        scheduleParameterHints(editor, "selection");
        return;
      }
      if (lastParameterHintsSelection && selectionState.line !== lastParameterHintsSelection.line) {
        parameterHintsArmed = false;
      }
      if (lastParameterHintsSelection && selectionState.line !== lastParameterHintsSelection.line) {
        valueSuggestionsArmed = false;
      }
      lastParameterHintsSelection = selectionState;
    })
  );

  Promise.resolve(ready)
    .then(() => updateEditor(window.activeTextEditor))
    .catch(() => {
      /* server failed to start; nothing to decorate */
    });
}

function registerDeprecatedDiagnosticDecorations(context) {
  const decorationType = window.createTextEditorDecorationType({
    textDecoration: "line-through"
  });
  const isVexaScript = (document) =>
    document && (document.languageId === "vexa" || document.uri.fsPath.endsWith(".vx"));

  function applyDecorations(editor) {
    if (!editor || !isVexaScript(editor.document)) {
      return;
    }
    const ranges = collectDeprecatedDiagnosticRanges(
      editor.document.uri.toString(),
      languages.getDiagnostics(editor.document.uri)
    ).map((range) => new Range(
      new Position(range.start.line, range.start.character),
      new Position(range.end.line, range.end.character)
    ));
    editor.setDecorations(decorationType, ranges);
  }

  function refreshVisibleEditors() {
    for (const editor of window.visibleTextEditors) {
      applyDecorations(editor);
    }
  }

  context.subscriptions.push(
    decorationType,
    languages.onDidChangeDiagnostics((event) => {
      const changedUris = new Set(event.uris.map((uri) => uri.toString()));
      for (const editor of window.visibleTextEditors) {
        if (changedUris.has(editor.document.uri.toString())) {
          applyDecorations(editor);
        }
      }
    }),
    window.onDidChangeVisibleTextEditors(() => refreshVisibleEditors()),
    window.onDidChangeActiveTextEditor((editor) => applyDecorations(editor))
  );

  refreshVisibleEditors();
}

function deactivate() {
  if (!client) {
    return undefined;
  }
  return client.stop();
}

module.exports = {
  activate,
  deactivate
};
