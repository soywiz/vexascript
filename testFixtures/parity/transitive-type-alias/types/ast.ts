export abstract class Node {
  kind: string = "node";
}
export abstract class Statement extends Node {}
export abstract class Expr extends Statement {}
export class Identifier extends Expr {
  constructor(public name: string) { super(); }
}
