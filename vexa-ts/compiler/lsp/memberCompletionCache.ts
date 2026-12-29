import type { CompletionItem } from "vscode-languageserver/node.js";
import { matchesCompletionPrefix } from "./completionModel";

// A completion after a dot enumerates the receiver's members. Keep only the
// last list, never an analysis session. The rest of the source must match
// exactly, including anything after the identifier being edited.
export class MemberCompletionCache {
  private last: { uri: string; text: string; offset: number; after: string; items: CompletionItem[] } | undefined;
  private revision = 0;

  invalidate(changedUri?: string): void {
    this.revision++;
    if (this.last?.uri !== changedUri) this.last = undefined;
  }

  capture(uri: string, text: string, offset: number): (items: CompletionItem[]) => void {
    const revision = ++this.revision;
    return items => {
      if (revision !== this.revision || text[offset - 1] !== ".") return;
      const after = text.slice(offset).replace(/^#?[$\u200c\u200d\p{ID_Continue}]*/u, "");
      this.last = { uri, text, offset, after, items };
    };
  }

  lookup(uri: string, text: string, offset: number): CompletionItem[] | undefined {
    const last = this.last;
    if (!last || uri !== last.uri || !last.items.length) return;
    // Ranges for bracket access, operators and imports remain valid when
    // both the entire source and the cursor match the original request.
    if (offset === last.offset && text === last.text) return last.items;
    const start = last.offset;
    if (!text.startsWith(last.text.slice(0, start)) || !text.endsWith(last.after)) return;
    const end = text.length - last.after.length;
    if (offset < start || offset > end || !/^#?[$\u200c\u200d\p{ID_Continue}]*$/u.test(text.slice(start, end))) {
      return;
    }
    const prefix = text.slice(start, offset);
    const matches = prefix ? last.items.filter(item => matchesCompletionPrefix(item.label, prefix)) : last.items;
    // Recovery can find other candidates on a miss. Recompute any edits
    // whose ranges might have changed with the identifier or cursor.
    if (!matches.length || matches.some(item => item.textEdit || item.additionalTextEdits)) return;
    return matches;
  }
}
