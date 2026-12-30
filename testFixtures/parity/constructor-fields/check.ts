import { type Expr, Header } from "./ast"
import { get } from "./get"
export function run(header: Header) {
  let callee: Expr
  const base = get(header)
  if (!base) return null
  ;({ callee } = base)
  return callee
}
