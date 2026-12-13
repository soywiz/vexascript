export interface BinaryExpression { operator: "add" | "multiply" }
export type BinaryOperator = BinaryExpression["operator"];
export type InfixOperator = BinaryOperator | "start" | "end";
export class Parser {
  parseOperator(input: InfixOperator | null): InfixOperator | null { return input; }
}
