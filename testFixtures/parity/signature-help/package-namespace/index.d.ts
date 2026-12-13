declare function pkg(x: string): pkg.Result;
declare namespace pkg {
  interface Result {
    value(): string;
  }
  export function helper(input: string, count: number): Result;
}
export = pkg;
