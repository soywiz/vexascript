import { point } from "./foreign.ts";
interface Position { line: number }
export function local(): number {
  const here: Position = { line: 3 };
  return here.line + point().offset;
}
