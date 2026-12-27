export type Flatten<T> = { [K in keyof T]: T[K] }
export type Writable<T> = { -readonly [K in keyof T]: T[K] }
