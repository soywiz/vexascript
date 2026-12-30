import { Header } from "./ast"
export function get(header: Header) {
  if (!header.extendsType) return null
  return { callee: header.extendsType }
}
