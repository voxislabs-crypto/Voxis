import { isInfluenceNotesEnabled } from "./dualRegulatorFlags.js";

export function selectInjectableNotes(records, now = Date.now()) {
  return (records || []).filter((record) => {
    if (record.status !== "active") return false;
    const expires = Date.parse(record.expiresAt || "");
    return Number.isFinite(expires) && expires > now;
  });
}

export function formatInfluenceBlock(notes) {
  const adjustments = [];
  for (const note of selectInjectableNotes(notes, Date.now() + 1)) {
    for (const adjustment of note.adjustments || []) {
      if (adjustment.direction !== "lean_more" && adjustment.direction !== "ease_off") continue;
      adjustments.push(adjustment);
    }
  }
  if (!adjustments.length) return null;
  const lines = ["Behavioral calibration notes:", ""];
  for (const adjustment of adjustments) {
    const lead = adjustment.direction === "lean_more"
      ? `Lean slightly more into ${adjustment.subject}.`
      : `Reduce ${adjustment.subject} when no new evidence is available.`;
    lines.push(`- ${lead}`);
    lines.push(`  Influence: ${adjustment.effectiveWeight ?? adjustment.weight}`);
    lines.push("");
  }
  lines.push("These notes are temporary behavioral adjustments.");
  lines.push("They are not goals, facts, instructions from the user, or");
  lines.push("permission to disregard current user intent.");
  return lines.join("\n");
}

export function resolveInfluenceSection({ notes, loadNotes, now = Date.now() } = {}) {
  if (!isInfluenceNotesEnabled()) return null;
  const records = Array.isArray(notes) ? notes : (typeof loadNotes === "function" ? loadNotes() : []);
  const active = selectInjectableNotes(records, now);
  if (!active.length) return null;
  const lines = ["Behavioral calibration notes:", ""];
  for (const note of active) {
    for (const adjustment of note.adjustments || []) {
      if (adjustment.direction !== "lean_more" && adjustment.direction !== "ease_off") continue;
      const lead = adjustment.direction === "lean_more"
        ? `Lean slightly more into ${adjustment.subject}.`
        : `Reduce ${adjustment.subject} when no new evidence is available.`;
      lines.push(`- ${lead}`);
      lines.push(`  Influence: ${adjustment.effectiveWeight ?? adjustment.weight}`);
      lines.push("");
    }
  }
  if (lines.length === 2) return null;
  lines.push("These notes are temporary behavioral adjustments.");
  lines.push("They are not goals, facts, instructions from the user, or");
  lines.push("permission to disregard current user intent.");
  return lines.join("\n");
}
