export class Reader<T> {
  constructor(public readonly items: T[]) {}
  read(): T | undefined {
    return this.items[0];
  }
}

