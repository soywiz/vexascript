declare class Base<T> {
    /**
     * Fit to the available space.
     * @example
     * panel.surface
     *     .fit(32)
     */
    fit(width: number, height?: number): void
    read(): T
}
declare class Left extends Base<string> {}
declare class Right extends Base<number> {}
export declare class Panel {
    surface: Left | Right
    /** Draw with the current brush. */
    draw(style?: Paint): this
    /** Draw with a color and opacity. */
    draw(color: number, alpha?: number): this
}
type Paint = number | string
interface Tools {
    reset(): void
    fill: () => void
}
export interface Panel extends Tools, Partial<import('./features').Features> {}
