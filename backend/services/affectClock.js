export const AFFECT_DECAY_REFERENCE_SECONDS = 60;
export const MAX_AFFECT_ELAPSED_SECONDS = 365 * 24 * 60 * 60;

export function elapsedSecondsSince(timestamp, nowMs = Date.now(), missingFallbackSeconds = 0) {
  const previousMs = typeof timestamp === "number"
    ? timestamp
    : Date.parse(String(timestamp || ""));
  const currentMs = Number(nowMs);
  if (!Number.isFinite(previousMs) || !Number.isFinite(currentMs)) {
    return Math.max(0, Math.min(MAX_AFFECT_ELAPSED_SECONDS, Number(missingFallbackSeconds) || 0));
  }
  return Math.max(0, Math.min(MAX_AFFECT_ELAPSED_SECONDS, (currentMs - previousMs) / 1000));
}

export function elapsedDecayFraction(ratePerInterval, elapsedSeconds, intervalSeconds = AFFECT_DECAY_REFERENCE_SECONDS) {
  const rate = Math.max(0, Math.min(0.99, Number(ratePerInterval) || 0));
  const elapsed = Math.max(0, Number(elapsedSeconds) || 0);
  const interval = Math.max(1, Number(intervalSeconds) || AFFECT_DECAY_REFERENCE_SECONDS);
  if (rate === 0 || elapsed === 0) return 0;
  return 1 - ((1 - rate) ** (elapsed / interval));
}

export function elapsedLinearAmount(amountPerInterval, elapsedSeconds, intervalSeconds) {
  const amount = Math.max(0, Number(amountPerInterval) || 0);
  const elapsed = Math.max(0, Number(elapsedSeconds) || 0);
  const interval = Math.max(1, Number(intervalSeconds) || AFFECT_DECAY_REFERENCE_SECONDS);
  return amount * elapsed / interval;
}