declare class Base<T> {
    fit(width: number, height?: number): void
    read(): T
}
declare class Left extends Base<string> {}
declare class Right extends Base<number> {}
export declare class Panel {
    surface: Left | Right
    draw(style?: number): this
    draw(color: number, alpha?: number): this
}
