export interface Document {
  readonly uri: string;
  getText(): string;
}
export declare namespace Document {
  function create(uri: string): Document;
}
export declare function open(path: string): { length: string };
