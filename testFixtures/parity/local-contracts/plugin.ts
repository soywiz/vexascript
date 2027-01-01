import type { Source, Output, Options, Plugin, Factory } from "./contracts.public"

async function make(x: string, map: Source): Promise<Output> {
  return { out: x, map }
}

export const create: Factory = (options: Options = {}): Plugin => {
  let queue: Promise<void> = Promise.resolve()
  return {
    name: "test",
    async run(this: Options, x: string) {
      if (!x) return null
      const pending = queue.then(() => make(x, { data: "a" }))
      queue = pending.then(() => undefined, () => undefined)
      return await pending
    }
  }
}
