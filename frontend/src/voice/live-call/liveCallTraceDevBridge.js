import { createLiveCallTraceCollector } from "./liveCallTraceCollector.js";

// Explicit, bounded diagnostics for local development. The collector is inert
// until started from DevTools and stores stage timings only (no conversation or
// audio content).
if (import.meta.env.DEV && typeof window !== "undefined") {
  const collector = createLiveCallTraceCollector({ maxEvents: 500 });
  window.__VOXIS_LIVE_CALL_TRACE__ = {
    start() {
      collector.clear();
      collector.start();
      console.info("[Voxis] Live-call trace started (max 500 stage events).");
    },
    stop() {
      collector.stop();
      console.info(`[Voxis] Live-call trace stopped (${collector.size} events).`);
    },
    clear() {
      collector.clear();
    },
    exportJsonl() {
      return collector.exportJsonl();
    },
    get size() {
      return collector.size;
    },
  };
  console.info("[Voxis] Live-call trace controls available at window.__VOXIS_LIVE_CALL_TRACE__.");
}
