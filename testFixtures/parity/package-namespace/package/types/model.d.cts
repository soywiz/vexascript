export type Status = "ready" | "pending"
export type Envelope<T> = [payload: T, revision: number]
