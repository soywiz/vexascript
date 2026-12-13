export interface IssueBase {
  readonly message: string;
}
export interface IssueA extends IssueBase {
  readonly code: "a";
}
export interface IssueB extends IssueBase {
  readonly code: "b";
}
export type Issue = IssueA | IssueB;