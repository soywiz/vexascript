import { Message as Kind } from "./lib/index.ts"

function read(word: { kind: Kind, text: string } | undefined): string {
  if (word?.kind === Kind.Basic) return word.text
  return "missing"
}

console.log(read({ kind: Kind.Basic, text: "ok" }), read(undefined))
