export type ExtractRendererOptions<T> = ViewSystemOptions;

export interface ViewSystemOptions {
  antialias?: boolean;
}

export interface SharedRendererOptions extends ExtractRendererOptions<typeof SharedSystems>, PixiMixins.RendererOptions {
  skipExtensionImports?: boolean;
}

export declare const SharedSystems: unknown[];