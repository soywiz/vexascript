type Convert = {
  (value: string): number
  <𝒯 extends string>(value: 𝒯, count?: number): () => 𝒯[]
  label: string
}
export declare const convert: Convert
export declare const after: string
