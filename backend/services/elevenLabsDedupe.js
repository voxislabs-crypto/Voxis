export const ELEVENLABS_DEDUPE_MS = 200;

const flights = new Map();

export function claimElevenLabsFlight(personalityId, now = Date.now(), outerSignal = null) {
  const id = String(Number(personalityId) || 0);
  const previous = flights.get(id);
  let cancelledPrevious = false;
  if (previous && now - previous.startedAt <= ELEVENLABS_DEDUPE_MS) {
    previous.controller.abort();
    cancelledPrevious = true;
  }

  const controller = new AbortController();
  let detach = () => {};
  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort();
    } else {
      const onAbort = () => controller.abort();
      outerSignal.addEventListener("abort", onAbort, { once: true });
      detach = () => outerSignal.removeEventListener("abort", onAbort);
    }
  }

  const flight = { controller, startedAt: now };
  flights.set(id, flight);
  return {
    signal: controller.signal,
    cancelledPrevious,
    release() {
      detach();
      detach = () => {};
      if (flights.get(id) === flight) flights.delete(id);
    },
  };
}

export function resetElevenLabsFlightsForTests() {
  for (const flight of flights.values()) flight.controller.abort();
  flights.clear();
}
