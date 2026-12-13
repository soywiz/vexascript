class Store<T> {
  constructor(public readonly label: T) {}
}
class Names extends Store<string> {}
export class Child extends Names {}
