export as namespace React

declare namespace React {
  function useState<S>(initialState: S): [S, (value: S) => void]
}

declare module "react" {
  export = React
}