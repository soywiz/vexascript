type Revision = number
export type Envelope<T> = [payload: T, revision: Revision]
export type Status = "ready" | "pending"
