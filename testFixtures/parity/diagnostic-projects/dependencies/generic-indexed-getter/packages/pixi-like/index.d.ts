export interface Canvas {
  setAttribute(name: string, value: string): void;
  style: { width: string };
}
export declare class WebGLRenderer<T = Canvas> {
  canvas: T;
}
export declare class WebGPURenderer<T = Canvas> {
  canvas: T;
}
export type Renderer<T = Canvas> = WebGLRenderer<T> | WebGPURenderer<T>;
export declare class Application<R extends Renderer = Renderer> {
  constructor();
  get canvas(): R['canvas'];
}