export interface Range {
  start: { line: number };
}
export declare namespace Range {
  function create(line: number): Range;
}
export declare function open(): Range;
