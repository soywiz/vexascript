export class Result {
  constructor(public label: string) {}
}
class TextResult extends Result {}
class OtherResult extends Result {}
export function first(): TextResult { return new TextResult("first"); }
export function second(): OtherResult { return new OtherResult("second"); }
