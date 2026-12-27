declare global {
  interface ReadonlyArray<T> { extra(): T }
  namespace Studio { interface Extras { volume: number } }
}
export {}
