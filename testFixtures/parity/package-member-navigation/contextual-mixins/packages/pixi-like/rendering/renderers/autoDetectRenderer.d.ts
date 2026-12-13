import type { RendererOptions } from "./types";

export interface AutoDetectOptions extends RendererOptions {
  preference?: "webgl" | "webgpu" | "canvas";
}