export namespace JSXInternal {
  export type TargetedEvent<Target extends EventTarget> = {
    readonly currentTarget: Target
  }
  export type EventHandler<E> = {
    bivarianceHack(event: E): void
  }["bivarianceHack"]
  export type MouseEventHandler<Target extends EventTarget> = EventHandler<TargetedEvent<Target>>
  export interface DOMAttributes<Target extends EventTarget> {
    onClick?: MouseEventHandler<Target> | undefined
  }
  export interface ButtonHTMLAttributes<Target extends EventTarget> extends DOMAttributes<Target> {}
  export interface IntrinsicElements {
    button: ButtonHTMLAttributes<HTMLButtonElement>
  }
}

export function render(value: unknown, parent: Element): void