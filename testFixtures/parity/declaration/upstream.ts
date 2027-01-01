export interface Factor { size: number }
export function scale(value: number, factor: Factor): number {
  return value * factor.size;
}
