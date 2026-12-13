export declare class WebGLRenderer {
  resize(desiredScreenWidth: number, desiredScreenHeight: number, resolution: number): void;
}

export declare class WebGPURenderer {
  resize(desiredScreenWidth: number, desiredScreenHeight: number, resolution: number): void;
}

export declare class CanvasRenderer {
  resize(desiredScreenWidth: number, desiredScreenHeight: number, resolution: number): void;
}

export type Renderer = WebGLRenderer | WebGPURenderer | CanvasRenderer;

export declare class Application {
  renderer: Renderer;
}