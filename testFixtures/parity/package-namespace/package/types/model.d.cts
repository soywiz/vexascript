export type Status = "ready" | "pending"
export type Envelope<T> = [payload: T, revision: number]
export type Title = string
export type Pair = [first: number, second: string]
export type ObjectAlias = { name: string }
