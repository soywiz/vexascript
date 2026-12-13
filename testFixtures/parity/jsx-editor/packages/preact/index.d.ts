export namespace JSXInternal {
  export type TargetedEvent<
    Target extends EventTarget = EventTarget,
    TypedEvent extends Event = Event
  > = Omit<TypedEvent, "currentTarget"> & {
    readonly currentTarget: Target
  }
  export interface RefObject<T> {
    current: T | null
  }
  export type RefCallback<T> = (instance: T | null) => void | (() => void)
  export type Ref<T> = RefObject<T> | RefCallback<T> | null
  export type EventHandler<E> = {
    bivarianceHack(event: E): void
  }["bivarianceHack"]
  export type MouseEventHandler<Target extends EventTarget> = EventHandler<TargetedEvent<Target>>
  export interface DOMAttributes<Target extends EventTarget> {
    onClick?: MouseEventHandler<Target> | undefined
    onSubmit?: EventHandler<TargetedEvent<Target>> | undefined
  }
  export interface ButtonHTMLAttributes<Target extends EventTarget> extends DOMAttributes<Target> {}
  export interface MathMathMLAttributes<Target extends EventTarget> {
    display?: Signalish<"block" | "inline" | undefined>
  }
  export type Signalish<T> = T
  export type DOMCSSProperties = {
    [key in keyof Omit<CSSStyleDeclaration, "item">]?: string | number | null | undefined
  }
  export type AllCSSProperties = {
    [key: string]: string | number | null | undefined
  }
  export interface CSSProperties extends AllCSSProperties, DOMCSSProperties {
    cssText?: string | null
  }
  export interface HTMLAttributes<Target extends EventTarget> extends DOMAttributes<Target> {
    onAbort?: (() => void)
    ref?: Ref<Target> | undefined
    style?: CSSProperties
  }
  export interface IntrinsicElements {
    button: ButtonHTMLAttributes<HTMLButtonElement>
    div: HTMLAttributes<HTMLDivElement>
    form: HTMLAttributes<HTMLFormElement>
    header: HTMLAttributes<HTMLElement>
    h1: HTMLAttributes<HTMLElement>
  }
}

export interface Context<T> {
  Provider: (props: { value: T; children?: unknown }) => unknown
}

export function createContext<T>(defaultValue: T): Context<T>
export function render(value: unknown, parent: Element): void