import type { Tone } from "../tone"
declare global {
  namespace Studio {
    interface Extras { tone: Tone; alternate: import("../tone").Tone }
  }
}
