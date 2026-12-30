export abstract class Expr {}
export class Header {
  constructor(public extendsType: Identifier) {}
}
export class Identifier extends Expr {
  constructor(public name: string) { super() }
}
