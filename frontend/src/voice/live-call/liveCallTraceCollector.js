// Local live-call trace collector: bounded in-memory capture of voice.stage
// events via the shared emitter. Isolated from the voice pipeline; start/stop are
// explicit; export returns JSONL; no content beyond the instrumentation contract.

import { disableVoiceStage, enableVoiceStage, onVoiceStage } from "./voiceTelemetry.js";

const DEFAULT_MAX_EVENTS = 200;

export function createLiveCallTraceCollector({ maxEvents = DEFAULT_MAX_EVENTS } = {}) {
  const events = [];
  let collecting = false;

  const listener = (event) => {
    if (!collecting) {
      return;
    }
    if (events.length >= maxEvents) {
      events.splice(0, events.length - maxEvents + 1);
    }
    events.push(event);
  };
  const unsubscribe = onVoiceStage(listener);

  function start() {
    collecting = true;
    enableVoiceStage();
  }

  function stop() {
    collecting = false;
    disableVoiceStage();
  }

  function clear() {
    events.length = 0;
  }

  function exportJsonl() {
    return events.map((event) => JSON.stringify(event)).join("\n");
  }

  function dispose() {
    stop();
    unsubscribe();
  }

  return {
    start,
    stop,
    clear,
    exportJsonl,
    get size() {
      return events.length;
    },
    dispose,
  };
}
