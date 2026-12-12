export interface Box<T> { value: T }
export interface Chain<T> {
    next(): this;
    wrap(): Box<this>;
    read(): T;
    convert<U>(value: U): Box<U>;
}
export interface NumberChain extends Chain<number> {}
export declare function begin(): NumberChain;
