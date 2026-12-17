import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadPersonaV2Contract, normalizePersonaV2Envelope } from "../services/personaV2Normalization.js";
import { createPersonaV2WorkspaceStore } from "../services/personaV2WorkspaceStore.js";
import { applyPersonaV2Workspace, readPersonaV2Envelope } from "../services/personaV2PersistenceAdapter.js";

function createPersonaTable(db) {
  db.exec(`
    CREATE TABLE personalities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      traits TEXT NOT NULL,
      quirks TEXT NOT NULL,
      mood TEXT NOT NULL,
      systemPrompt TEXT NOT NULL,
      sourceQuery TEXT NOT NULL DEFAULT '',
      sourceUrls TEXT NOT NULL DEFAULT '[]',
      researchSummary TEXT NOT NULL DEFAULT '',
      speechStyle TEXT NOT NULL DEFAULT '',
      notablePhrases TEXT NOT NULL DEFAULT '[]',
      researchSources TEXT NOT NULL DEFAULT '[]',
      voiceProfile TEXT NOT NULL DEFAULT '{}',
      behaviorRules TEXT NOT NULL DEFAULT '[]',
      goals TEXT NOT NULL DEFAULT '[]',
      coreValues TEXT NOT NULL DEFAULT '[]',
      creativeContext TEXT NOT NULL DEFAULT 'default',
      narrativeMode INTEGER DEFAULT 0,
      moodBaseline TEXT NOT NULL DEFAULT '{}',
      moodState TEXT NOT NULL DEFAULT '{}',
      moodSensitivity REAL NOT NULL DEFAULT 1,
      expressionProfile TEXT NOT NULL DEFAULT '{}',
      bigFiveProfile TEXT NOT NULL DEFAULT '{}',
      alignmentProfile TEXT NOT NULL DEFAULT '{}',
      responseFocusProfile TEXT NOT NULL DEFAULT '{}',
      expressionStyle TEXT NOT NULL DEFAULT '{}',
      stateFlaws TEXT NOT NULL DEFAULT '{}',
      gender TEXT NOT NULL DEFAULT '',
      avatarImageUrl TEXT NOT NULL DEFAULT '',
      singingProfile TEXT NOT NULL DEFAULT '{}',
      ownerId INTEGER,
      emotionDrift TEXT NOT NULL DEFAULT '{}',
      llmConfig TEXT NOT NULL DEFAULT '{}',
      prosodyTemplatePath TEXT NOT NULL DEFAULT '',
      cloneReferenceClipPath TEXT NOT NULL DEFAULT '',
      voiceTags TEXT NOT NULL DEFAULT '[]',
      vocalMannerisms TEXT NOT NULL DEFAULT '{}'
    )
  `);
}

function insertLegacyPersona(db, ownerId = 77) {
  return db.prepare(`
    INSERT INTO personalities (
      name, description, traits, quirks, mood, systemPrompt, sourceQuery,
      sourceUrls, researchSummary, speechStyle, notablePhrases, researchSources,
      voiceProfile, behaviorRules, goals, coreValues, creativeContext,
      narrativeMode, moodBaseline, moodSensitivity, expressionProfile,
      bigFiveProfile, alignmentProfile, responseFocusProfile, expressionStyle,
      stateFlaws, gender, avatarImageUrl, singingProfile, ownerId, moodState,
      emotionDrift, llmConfig, prosodyTemplatePath, cloneReferenceClipPath,
      voiceTags, vocalMannerisms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "Legacy Persona", "Original description", JSON.stringify(["curious"]),
    JSON.stringify(["observant"]), "calm", "KEEP GENERATED PROMPT",
    "legacy source", "[]", "", "measured", "[]", "[]",
    JSON.stringify({
      engine: "piper",
      piperModelPath: "D:/models/voice.onnx",
      selectedVoiceSample: { path: "D:/samples/voice.wav" },
      preferredVoice: "legacy-voice",
    }),
    "[]", "[]", JSON.stringify(["honesty"]), "default", 0,
    JSON.stringify({ valence: 0.1, arousal: 0.2, dominance: 0.3 }),
    1.1,
    JSON.stringify({ preset: "auto", calmness: 0.5, intensity: 0.5, blinkRate: 0.5, gazeDrift: 0.5 }),
    JSON.stringify({ openness: 0.5, conscientiousness: 0.5, extraversion: 0.5, agreeableness: 0.5, neuroticism: 0.5 }),
    JSON.stringify({ enabled: false, alignment: "true_neutral" }),
    JSON.stringify({ defaultLens: "balanced", lenses: [] }),
    JSON.stringify({ sentenceStyle: "measured", interruptionRate: 0, energy: "medium", rules: [] }),
    "{}", "", "", "{}", ownerId,
    JSON.stringify({ valence: 0.7, arousal: 0.6, dominance: 0.5 }),
    JSON.stringify({ joy: 0.8 }), JSON.stringify({ apiKey: "keep-provider-secret" }),
    "D:/prosody/template.json", "D:/clone/reference.wav", JSON.stringify(["legacy-tag"]),
    JSON.stringify({ items: ["hmm"], frequency: 0.2 }),
  ).lastInsertRowid;
}

describe("Persona V2 canonical persistence adapter", () => {
  it("applies MODIFY_PERSONA atomically while preserving runtime and subsystem-owned data", async () => {
    const db = new Database(":memory:");
    try {
      createPersonaTable(db);
      const personaId = insertLegacyPersona(db);
      const contract = await loadPersonaV2Contract();
      const base = readPersonaV2Envelope(db, personaId, 77, contract);
      const store = createPersonaV2WorkspaceStore({ db, idFactory: () => "modify-workspace" });
      const workspace = store.createWorkspace({
        ownerId: 77,
        operation: "MODIFY_PERSONA",
        personaId,
        baseEnvelope: base,
        envelope: base,
      });

      const working = normalizePersonaV2Envelope({
        spec: {
          identity: { description: "Updated through Persona V2." },
          behavior: { traits: ["curious", "analytical"], values: ["honesty", "clarity"] },
          voice: { profile: { preferredVoice: "new-voice" } },
        },
      }, contract, { baseEnvelope: base, operation: "MODIFY_PERSONA" });
      expect(working.ok).toBe(true);

      const draft = store.saveDraft({
        id: workspace.id,
        ownerId: 77,
        expectedVersion: 1,
        envelope: working.value,
      });
      const validated = store.recordValidation({
        id: workspace.id, ownerId: 77, expectedVersion: draft.version, ok: true, issues: [],
      });
      const authorized = store.authorizeWorkspace({
        id: workspace.id, ownerId: 77, expectedVersion: validated.version,
        confirmation: "I authorize the persona changes.",
      });
      const applied = store.applyWorkspace({
        id: workspace.id,
        ownerId: 77,
        expectedVersion: authorized.version,
        applyCanonical: (args) => applyPersonaV2Workspace({ ...args, contract }),
      });

      expect(applied.status).toBe("applied");
      const row = db.prepare("SELECT * FROM personalities WHERE id = ?").get(personaId);
      expect(row.description).toBe("Updated through Persona V2.");
      expect(JSON.parse(row.traits)).toEqual(["curious", "analytical"]);
      expect(JSON.parse(row.coreValues)).toEqual(["honesty", "clarity"]);
      expect(JSON.parse(row.voiceProfile).preferredVoice).toBe("new-voice");
      expect(JSON.parse(row.voiceProfile).piperModelPath).toBe("D:/models/voice.onnx");
      expect(JSON.parse(row.voiceProfile).selectedVoiceSample.path).toBe("D:/samples/voice.wav");

      expect(row.systemPrompt).toBe("KEEP GENERATED PROMPT");
      expect(row.moodState).toBe(JSON.stringify({ valence: 0.7, arousal: 0.6, dominance: 0.5 }));
      expect(row.emotionDrift).toBe(JSON.stringify({ joy: 0.8 }));
      expect(row.llmConfig).toBe(JSON.stringify({ apiKey: "keep-provider-secret" }));
      expect(row.prosodyTemplatePath).toBe("D:/prosody/template.json");
      expect(row.cloneReferenceClipPath).toBe("D:/clone/reference.wav");
      expect(row.voiceTags).toBe(JSON.stringify(["legacy-tag"]));
      expect(row.vocalMannerisms).toBe(JSON.stringify({ items: ["hmm"], frequency: 0.2 }));
      expect(row.ownerId).toBe(77);
    } finally {
      db.close();
    }
  });

  it("rejects stale MODIFY_PERSONA snapshots without applying any fields", async () => {
    const db = new Database(":memory:");
    try {
      createPersonaTable(db);
      const personaId = insertLegacyPersona(db);
      const contract = await loadPersonaV2Contract();
      const base = readPersonaV2Envelope(db, personaId, 77, contract);
      const store = createPersonaV2WorkspaceStore({ db, idFactory: () => "stale-workspace" });
      const workspace = store.createWorkspace({
        ownerId: 77, operation: "MODIFY_PERSONA", personaId, baseEnvelope: base, envelope: base,
      });
      const working = normalizePersonaV2Envelope({
        spec: { identity: { description: "Should not apply." } },
      }, contract, { baseEnvelope: base, operation: "MODIFY_PERSONA" });
      const draft = store.saveDraft({ id: workspace.id, ownerId: 77, expectedVersion: 1, envelope: working.value });
      const valid = store.recordValidation({ id: workspace.id, ownerId: 77, expectedVersion: draft.version, ok: true });
      const auth = store.authorizeWorkspace({
        id: workspace.id, ownerId: 77, expectedVersion: valid.version,
        confirmation: "I authorize this change.",
      });

      db.prepare("UPDATE personalities SET description = ? WHERE id = ?").run("Changed elsewhere.", personaId);
      expect(() => store.applyWorkspace({
        id: workspace.id,
        ownerId: 77,
        expectedVersion: auth.version,
        applyCanonical: (args) => applyPersonaV2Workspace({ ...args, contract }),
      })).toThrow("changed after this workspace was opened");

      expect(db.prepare("SELECT description FROM personalities WHERE id = ?").get(personaId).description)
        .toBe("Changed elsewhere.");
      expect(store.getWorkspace(workspace.id, 77).status).toBe("authorized");
    } finally {
      db.close();
    }
  });

  it("creates a new owner-scoped persona without importing runtime secrets or local paths", async () => {
    const db = new Database(":memory:");
    try {
      createPersonaTable(db);
      const contract = await loadPersonaV2Contract();
      const normalized = normalizePersonaV2Envelope({
        spec: {
          identity: { name: "New Persona", description: "Created by V2." },
          voice: { profile: { engine: "piper", preferredVoice: "new-voice" } },
        },
      }, contract);
      expect(normalized.ok).toBe(true);

      const store = createPersonaV2WorkspaceStore({ db, idFactory: () => "create-workspace" });
      const workspace = store.createWorkspace({
        ownerId: 88, operation: "CREATE_PERSONA", envelope: normalized.value,
      });
      const valid = store.recordValidation({
        id: workspace.id, ownerId: 88, expectedVersion: 1, ok: true,
      });
      const auth = store.authorizeWorkspace({
        id: workspace.id, ownerId: 88, expectedVersion: valid.version,
        confirmation: "I authorize creation.",
      });
      const applied = store.applyWorkspace({
        id: workspace.id,
        ownerId: 88,
        expectedVersion: auth.version,
        applyCanonical: (args) => applyPersonaV2Workspace({ ...args, contract }),
      });

      expect(applied.status).toBe("applied");
      expect(applied.personaId).toBeGreaterThan(0);
      const row = db.prepare("SELECT * FROM personalities WHERE id = ?").get(applied.personaId);
      expect(row.ownerId).toBe(88);
      expect(row.name).toBe("New Persona");
      expect(row.systemPrompt).toBe("");
      expect(JSON.parse(row.llmConfig)).toEqual({});
      expect(JSON.parse(row.moodState)).toEqual({});
      expect(JSON.parse(row.voiceProfile).piperModelPath).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
