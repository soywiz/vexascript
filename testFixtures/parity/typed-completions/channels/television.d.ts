import { Registry } from "./channel"
declare const displays: (typeof import("./extras").Video | typeof import("./extras").Photo)[]
export interface Television extends Registry<typeof displays> {}
export declare class Television { signal: number }
