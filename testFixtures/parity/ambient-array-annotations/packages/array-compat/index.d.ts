interface RelativeIndexable<T> { at(index: number): T | undefined; }
interface Array<T> extends RelativeIndexable<T> {}
interface ReadonlyArray<T> extends RelativeIndexable<T> {}
