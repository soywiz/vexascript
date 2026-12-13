export type ColorSource = string | number;
export interface ApplicationOptions {
  width?: number;
  height?: number;
  resolution?: number;
  antialias?: boolean;
}
export class View {
  x: number;
  y: number;
}
export class Container<C extends View = View> extends View {
  addChild<U extends View[]>(...children: U): unknown;
}
export class Graphics extends Container {
  beginFill(color: ColorSource): this;
  drawRoundedRect(...args: Parameters<GraphicsContext["roundRect"]>): this;
}
export interface GraphicsContext {
  roundRect(x: number, y: number, width: number, height: number, radius: number): void;
}
export class Application {
  stage: Container;
  init(options: Partial<ApplicationOptions>): Promise<void>;
}