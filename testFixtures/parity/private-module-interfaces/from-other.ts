import { point } from "./foreign.ts";
interface Position { line: number }
export function local(): number { const here: Position = point(); return here.line; }
