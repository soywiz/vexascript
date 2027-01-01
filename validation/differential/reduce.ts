// A stable path distinguishes unrelated failures in the same comparison.
export function mismatch(a: unknown, b: unknown, path = ""): string | undefined {
  if (Object.is(a, b)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return path ? path + ".length" : "length";
    for (let i = 0; i < a.length; i++) {
      const diff = mismatch(a[i], b[i], path + "[" + i + "]");
      if (diff) return diff;
    }
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const field = path ? path + "." + key : key;
      if (!Object.prototype.hasOwnProperty.call(left, key) || !Object.prototype.hasOwnProperty.call(right, key)) return field;
      const diff = mismatch(left[key], right[key], field);
      if (diff) return diff;
    }
    return;
  }
  return path || "$";
}

export async function minimize(source: string, reproduces: (text: string) => Promise<boolean>): Promise<string> {
  const seen = new Set([source]);
  for (const units of [/[^\n]*\n|[^\n]+$/g, /\w+|\s+|[^\w\s]/gu]) {
    let chunks: string[] = source.match(units) ?? [];
    let width = Math.ceil(chunks.length / 2);
    while (width > 0) {
      let changed = false;
      for (let i = 0; i < chunks.length;) {
        const parts = chunks.slice(0, i).concat(chunks.slice(i + width));
        const text = parts.join("");
        if (!seen.has(text)) {
          seen.add(text);
          if (await reproduces(text)) {
            chunks = parts;
            source = text;
            changed = true;
            continue;
          }
        }
        i += width;
      }
      if (!changed) width = Math.floor(width / 2);
    }
  }
  return source;
}
