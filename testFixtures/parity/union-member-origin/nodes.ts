export class Node {
  constructor(public label: string) {}
}
class Child extends Node {}
export class First {
  child: Child | undefined = new Child("first");
}
export class Second {
  child: Child | undefined = new Child("second");
}
