import type { CompletionItem } from "vscode-languageserver/node.js";
import { matchesCompletionPrefix } from "./completionModel";

// A completion after a dot enumerates the receiver's members. Keep only the
// last list, never an analysis session. The rest of the source must match
// exactly, including anything after the identifier being edited.
export class MemberCompletionCache {
  private last: { uri: string; before: string; after: string; items: CompletionItem[] } | undefined;
  private revision = 0;

  invalidate(changedUri?: string): void {
    this.revision++;
    if (this.last?.uri !== changedUri) this.last = undefined;
  }

  capture(uri: string, text: string, offset: number): (items: CompletionItem[]) => void {
    const revision = ++this.revision;
    return items => {
      if (revision !== this.revision || text[offset - 1] !== ".") return;
      const after = text.slice(offset).replace(/^[A-Za-z_][A-Za-z0-9_]*/, "");
      this.last = { uri, before: text.slice(0, offset), after, items };
    };
  }

  lookup(uri: string, text: string, offset: number): CompletionItem[] | undefined {
    const last = this.last;
    if (!last || uri !== last.uri || !text.startsWith(last.before) || !text.endsWith(last.after)) return;
    const start = last.before.length;
    const end = text.length - last.after.length;
    if (offset < start || offset > end || !/^(?:[A-Za-z_][A-Za-z0-9_]*)?$/.test(text.slice(start, end))) {
      return;
    }
    const prefix = text.slice(start, offset);
    const matches = prefix ? last.items.filter(item => matchesCompletionPrefix(item.label, prefix)) : last.items;
    // Recovery can find other candidates on a miss. Operators and auto-imports
    // have edits tied to source ranges and must be built for the new request.
    if (!matches.length || matches.some(item => item.textEdit || item.additionalTextEdits)) return;
    return matches;
  }
}
