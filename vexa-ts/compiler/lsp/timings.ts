import type { Connection } from "vscode-languageserver/node.js";
import { monotonicNow } from "compiler/utils/time";
import type { ClientSettings } from "./clientSettings";

const SLOW_LSP_OPERATION_MS = 250;
const SUPER_SLOW_LSP_OPERATION_MS = 750;

function formatDurationMs(ms: number): string {
  return (ms >= 10 ? ms.toFixed(1) : ms.toFixed(2)) + "ms";
}

export function slowLspTimingWarning(operationName: string, durationMs: number): string | null {
  const label = durationMs >= SUPER_SLOW_LSP_OPERATION_MS
    ? "🚨 SUPER SLOW"
    : durationMs >= SLOW_LSP_OPERATION_MS
      ? "⚠️ SLOW"
      : null;
  return label
    ? `${label} ${operationName} took ${formatDurationMs(durationMs)}`
    : null;
}

export class Timings {
  constructor(private connection: Connection, private settings: ClientSettings) {}

  logTiming(message: string): void {
    if (this.settings.timings) this.connection.console.info(`[Timing] ${message}`);
  }

  logCacheTiming(name: string, state: "hit" | "miss", version: number): void {
    if (this.settings.timingCacheEvents) this.logTiming(`${name} cache ${state} v${version}`);
  }

  logElapsedTiming(name: string, ms: number, work = ""): void {
    if (!this.settings.timings) return;
    this.logTiming(`${name} self ${formatDurationMs(ms)}${work}`);
    const warning = slowLspTimingWarning(`${name} self`, ms);
    if (warning) this.logTiming(warning);
  }

  // Measure only synchronous work, even when the handler returns a promise.
  logOperationTiming<T>(name: string, run: () => T): T {
    const started = monotonicNow();
    try {
      return run();
    } finally {
      this.logElapsedTiming(name, monotonicNow() - started);
    }
  }
}
