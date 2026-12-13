export function normalizeInterruptionRate(value) {
  if (value === null || value === undefined || value === "") {
    return 0.3;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0.3;
}
