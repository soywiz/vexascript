export interface Renderer {
  resize(width: number, height: number): void;
}

export declare class Application<R = Renderer> {
  renderer: R;
  constructor();
}