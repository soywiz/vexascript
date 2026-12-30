export class Registry {
  readonly tags = new Set<string>();
  readonly entries = new WeakMap<object, number>();
  readonly visited = new WeakSet<object>();
}
