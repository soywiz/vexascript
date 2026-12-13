export interface Base {
}

export declare class Base {
  x: number;
}

export interface Widget extends Base {
}

export declare class Widget extends Base {
  drawRoundedRect(x: number, y: number, width: number, height: number, radius: number): this;
}