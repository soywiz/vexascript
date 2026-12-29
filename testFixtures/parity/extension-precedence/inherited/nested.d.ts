export declare class Box {
    position: number
    paint(width: number, height?: number): this
}
declare class Middle extends Box {}
export declare class Child extends Middle {}
