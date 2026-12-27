declare global {
  namespace Addons {
    interface Shared { image: string }
    interface Local { volume: number }
    interface Remote { volume: number }
  }
}
export {}
