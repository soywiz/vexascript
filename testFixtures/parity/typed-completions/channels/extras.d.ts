/// <reference path="./features.d.ts" />
declare global {
  namespace Addons {
    interface Shared { audio: boolean }
  }
}
interface Playable {
  reset?(): void
}
export declare class Video implements Playable {
  static info: { readonly tag: "film" }
  duration: number
}
export declare class Photo {
  static info: { readonly tag: "photo" }
  width: number
}
