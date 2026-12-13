export interface Schema {
  title: string;
}

export declare const defaultSchema: () => Schema;
export default function createSchema(): Schema;
export namespace Models {
  export interface User {
    name: string;
  }
}
