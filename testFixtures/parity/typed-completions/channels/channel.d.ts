import { Photo } from "./extras"
declare class Hub {
  active: boolean
  tune(number: number): void
  tune(name: string): void
}
declare namespace Hub {
  interface Metadata { value: string }
  const fallback: string
}
type Extras = Addons.Shared & { ping: number }
export interface Local extends Hub, Addons.Local, Extras {}
export declare class Local extends Hub { path: string }
export interface Remote extends Hub, Addons.Remote, Extras {}
export declare class Remote extends Hub { port: number }
export type Channel = Local | Remote
export declare class Connection extends Hub { current: Channel }
export declare function connect(): Channel
type InstanceType<T extends new (...args: any) => any> = T extends new (...args: any) => infer R ? R : any
type Traits<T extends readonly any[]> = T[number]["info"]["tag"]
export type Registry<T extends readonly any[]> = {
  [K in Traits<T>]: InstanceType<Extract<T[number], { info: { tag: K } }>>
}
declare class Mail {
  static info: { readonly tag: "message" }
  send(): void
}
declare const entries: (typeof Mail | typeof import("./extras").Video | typeof Photo)[]
export interface Player extends Registry<typeof entries> {}
export declare class Player { signal: number }
