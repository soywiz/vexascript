export interface Box<T> { payload: T }
export declare function wrap<T>(value: T): Box<T>;
