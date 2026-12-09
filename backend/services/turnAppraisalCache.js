import { createHash } from "node:crypto";

const CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_ENTRIES = 512;
const entries = new Map();

function stableScope({ turnId, userId, personalityId }) {
  const normalizedTurnId = String(turnId || "").trim();
  const persona = Number(personalityId);
  const user = userId == null ? null : Number(userId);
  if (!normalizedTurnId || normalizedTurnId.length > 200) return null;
  if (!Number.isInteger(persona) || persona <= 0) return null;
  if (user != null && (!Number.isInteger(user) || user <= 0)) return null;
  return { turnId: normalizedTurnId, userId: user, personalityId: persona };
}

function cacheKey(scope, input) {
  const payload = JSON.stringify({ scope, input });
  return createHash("sha256").update(payload).digest("hex");
}

function prune(now = Date.now()) {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now && !entry.pending) entries.delete(key);
  }
  while (entries.size > MAX_ENTRIES) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey == null) break;
    entries.delete(oldestKey);
  }
}

export async function getOrComputeTurnAppraisal({ turnId, userId = null, personalityId, input, compute }) {
  if (typeof compute !== "function") throw new TypeError("An appraisal compute function is required.");
  const scope = stableScope({ turnId, userId, personalityId });
  if (!scope) {
    return { value: await compute(), cacheHit: false, cacheable: false };
  }

  const now = Date.now();
  prune(now);
  const key = cacheKey(scope, input);
  const cached = entries.get(key);
  if (cached && cached.expiresAt > now) {
    entries.delete(key);
    entries.set(key, cached);
    const value = cached.pending ? await cached.pending : cached.value;
    return { value: value == null ? value : structuredClone(value), cacheHit: true, cacheable: true };
  }

  const pending = Promise.resolve().then(compute);
  entries.set(key, { pending, expiresAt: now + CACHE_TTL_MS });
  try {
    const value = await pending;
    entries.set(key, { value: value == null ? value : structuredClone(value), expiresAt: Date.now() + CACHE_TTL_MS });
    prune();
    return { value, cacheHit: false, cacheable: true };
  } catch (error) {
    entries.delete(key);
    throw error;
  }
}

export function clearTurnAppraisalCache() {
  entries.clear();
}

export function getTurnAppraisalCacheSize() {
  prune();
  return entries.size;
}
