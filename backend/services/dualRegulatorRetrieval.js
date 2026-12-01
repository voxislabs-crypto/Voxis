import db from "../db/db.js";
import { isMemoryLayersEnabled } from "./dualRegulatorFlags.js";

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function isCurrentMemory(memory, nowMs = Date.now()) {
  if (!memory) return false;
  if (memory.supersededBy) return false;
  const status = memory.review?.status;
  if (status === "expired" || status === "deleted" || status === "superseded") return false;
  if (memory.expiresAt) {
    const expires = Date.parse(memory.expiresAt);
    if (Number.isFinite(expires) && expires <= nowMs) return false;
  }
  return true;
}

export function layerPreference(memory) {
  if (memory?.layer === "recent") return 2;
  if (memory?.layer === "working") return 1;
  return 0;
}

export function recentBeforeLongTerm(left, right) {
  return layerPreference(right.memory) - layerPreference(left.memory);
}

export function governRetrievedMemories(memories, nowMs = Date.now()) {
  if (!isMemoryLayersEnabled() || !Array.isArray(memories) || memories.length === 0) {
    return memories;
  }
  try {
    const ids = memories
      .map((memory) => Number(memory.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    if (!ids.length) return memories;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = db.prepare(
      `SELECT id, layer, expiresAt, supersededBy, reviewJson
       FROM personality_memory
       WHERE id IN (${placeholders})`,
    ).all(...ids);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return memories
      .map((memory) => {
        const extra = byId.get(memory.id);
        if (!extra) return memory;
        return {
          ...memory,
          layer: extra.layer || "working",
          expiresAt: extra.expiresAt || null,
          supersededBy: extra.supersededBy || null,
          review: parseJson(extra.reviewJson, {}),
        };
      })
      .filter((memory) => isCurrentMemory(memory, nowMs));
  } catch (error) {
    console.warn("[DualRegulator] retrieval governance skipped:", error?.message || error);
    return memories;
  }
}
