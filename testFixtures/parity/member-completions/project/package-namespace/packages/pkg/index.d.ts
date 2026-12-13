declare function pkg(x: string): pkg.Result;
declare namespace pkg {
  interface Result {
    value(): string;
  }
  export function helper(): Result;
  export function parse(input: string): Result;
}
export = pkg;