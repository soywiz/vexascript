export interface Stream { read: string }
export interface Options { input: string; delay: number }
export declare function start(stream: Stream, reset?: boolean): void
export declare function start(options: Options): void
export interface Common { entry: string }
export declare function merge(options: Common & { mode?: string }): void
