interface EventTarget {}
interface Event {
  preventDefault(): void
}
interface DOMStringMap {
  [name: string]: string | undefined
}
interface Element extends EventTarget {}
interface HTMLElement extends Element {
  dataset: DOMStringMap
}
interface HTMLFormElement extends HTMLElement {}
interface HTMLButtonElement extends HTMLElement {
  click(): void
  disabled: boolean
}
interface HTMLDivElement extends HTMLElement {}
interface CSSStyleDeclaration {
  color: string
  display: string
  gap: string
  overflow: string
}