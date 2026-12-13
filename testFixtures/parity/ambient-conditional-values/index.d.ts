interface AbortController {
  readonly signal: { readonly aborted: boolean };
}
declare var AbortController: typeof globalThis extends { ambientBrowser: any; AbortController: infer T }
  ? T
  : { prototype: AbortController; new(): AbortController };
