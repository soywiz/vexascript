declare module "child_process" {
  class ChildProcess {
    on(event: "exit", listener: (code: number | null) => void): this;
  }
  interface Output extends ChildProcess {
    pid: number;
  }
  export function spawn(command: string, args: string[]): Output;
}

declare module "node:child_process" {
  export * from "child_process";
}
