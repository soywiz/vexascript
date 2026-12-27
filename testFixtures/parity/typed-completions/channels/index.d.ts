/// <reference path="./features.d.ts" />
/// <reference path="./extras.d.ts" />
export * from "./channel"
export * from "./api/player"
declare global {
  namespace Addons {
    interface Shared { balance: number }
  }
}
