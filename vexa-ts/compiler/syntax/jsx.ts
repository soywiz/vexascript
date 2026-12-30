export function isJsxComponent(tag: string): boolean {
    return /^\p{Lu}/u.test(tag) || tag.includes(".");
}

/**
 * Applies JSX whitespace normalization to raw element text: whitespace runs that
 * span a line break collapse, leading/trailing blank lines are removed, and the
 * surviving lines are joined with single spaces. Text without a line break keeps
 * its inner spacing intact (matching JSX/TSX semantics).
 */
export function normalizeJsxText(raw: string): string {
    const lines = raw.split(/\r\n|\n|\r/);
    const pieces: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i] ?? "";
        if (i !== 0) {
            line = line.replace(/^[ \t]+/, "");
        }
        if (i !== lines.length - 1) {
            line = line.replace(/[ \t]+$/, "");
        }
        if (line.length > 0) {
            pieces.push(line);
        }
    }
    return pieces.join(" ");
}
