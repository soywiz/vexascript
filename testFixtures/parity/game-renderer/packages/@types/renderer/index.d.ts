export class Layer {
  x: number
  y: number
  move(dx: number): void
}
export class Shape extends Layer {
  draw(): void
}
