import type { AutoDetectOptions } from "../rendering/renderers/autoDetectRenderer";

export interface ApplicationOptions extends AutoDetectOptions, PixiMixins.ApplicationOptions {
}

export declare class Application {
  init(options?: Partial<ApplicationOptions>): Promise<void>;
}