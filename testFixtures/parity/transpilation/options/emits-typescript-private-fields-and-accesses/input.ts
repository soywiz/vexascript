class Counter {
  #value = 1
  read(): number { return this.#value }
}
const counter = Counter()
counter.read()