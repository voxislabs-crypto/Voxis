import "dotenv/config";
import fs from "fs";
import db from "../db/db.js";
import {
  createPersonality,
  getPersonalityById,
  updatePersonality,
  updatePersonalityProsodyTemplate,
  updatePersonalityVoiceSampleAnalysis,
} from "../models/personalityModel.js";
import { getUserByClerkId, getUserById } from "../models/userModel.js";

function hydrate(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function resolveOwnerId(requested) {
  const numeric = Number(requested);
  if (Number.isInteger(numeric) && numeric > 0 && getUserById(numeric)) {
    return numeric;
  }

  // Local Voxis auth is the Kai account (clerkId "1"). The JSON's ownerId
  // is only used when that user row actually exists.
  const kai = getUserByClerkId("1");
  if (kai?.id) return Number(kai.id);

  throw new Error("No owner for Metaphysical Inquiry Engine. Kai (clerkId 1) is missing.");
}

function toPayload(raw, ownerId) {
  const payload = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "id") continue;
    payload[key] = hydrate(value);
  }

  // createPersonality / updatePersonality persist core values from `values`.
  payload.values = Array.isArray(payload.values)
    ? payload.values
    : Array.isArray(payload.coreValues)
      ? payload.coreValues
      : [];
  payload.ownerId = ownerId;
  return payload;
}

function findExisting(name) {
  return db
    .prepare(
      `SELECT id, ownerId
       FROM personalities
       WHERE name = ?
       ORDER BY id DESC
       LIMIT 1`,
    )
    .get(name);
}

const raw = fs.readFileSync(new URL("../../metaphysical_inquiry_engine.json", import.meta.url), "utf8");
const personas = JSON.parse(raw);

for (const persona of personas) {
  const ownerId = resolveOwnerId(persona.ownerId);
  const payload = toPayload(persona, ownerId);
  const existing = findExisting(payload.name);

  let saved;
  let action;
  if (existing) {
    saved = updatePersonality(existing.id, payload);
    db.prepare(`UPDATE personalities SET ownerId = ? WHERE id = ?`).run(ownerId, existing.id);
    action = "updated";
  } else {
    saved = createPersonality(payload);
    saved = updatePersonality(saved.id, payload);
    db.prepare(`UPDATE personalities SET ownerId = ? WHERE id = ?`).run(ownerId, saved.id);
    action = "created";
  }

  updatePersonalityProsodyTemplate(saved.id, {
    template: payload.prosodyTemplate || {},
    templatePath: payload.prosodyTemplatePath || "",
    sourceUrl: payload.prosodySourceUrl || "",
    updatedAt: payload.prosodyUpdatedAt || "",
  });
  updatePersonalityVoiceSampleAnalysis(saved.id, {
    analysis: payload.voiceSampleAnalysis || {},
  });

  const row = getPersonalityById(saved.id);
  console.log(
    JSON.stringify(
      {
        action,
        id: row.id,
        name: row.name,
        ownerId: row.ownerId,
        traits: row.traits,
        values: row.values,
        goals: row.goals,
        temperature: row.llmConfig?.temperature ?? null,
      },
      null,
      2,
    ),
  );
}
