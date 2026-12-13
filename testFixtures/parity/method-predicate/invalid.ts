abstract class Expression {}
class Call extends Expression {
  readonly parameters: number[] = [1];
}
class Lambda extends Expression {
  readonly parameters: number[] = [2];
}
class Literal extends Expression {}
class Checker {
  private isCallable(expression: Expression): expression is Call | Lambda {
    return expression instanceof Call || expression instanceof Lambda;
  }
  count(expression: Expression): string {
    if (this.isCallable(expression)) {
      return expression.parameters.length;
    }
    return "";
  }
}
export function describe(): string {
  return new Checker().count(new Lambda()) + new Checker().count(new Literal());
}
