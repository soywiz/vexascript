export class Value {
  constructor(public label: string) {}
}
class DetailedValue extends Value {}
export type Item = Value | DetailedValue;
export class Choices {
  items: Item[] = [new Value("a"), new DetailedValue("b")];
}
