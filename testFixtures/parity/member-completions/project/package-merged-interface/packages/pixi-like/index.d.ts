export interface ChildrenHelperMixin {
  addChild(): void;
  addChildAt(index: number): void;
}

declare global {
  namespace PixiMixins {
    interface Container extends ChildrenHelperMixin {}
  }
}

export interface Container extends PixiMixins.Container {}

export declare class Container {
}

export { };