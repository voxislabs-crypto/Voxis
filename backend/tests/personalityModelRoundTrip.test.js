import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

let db;
let createPersonality;
let getPersonalityById;
let updatePersonality;
let tempDir;

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "voxis-persona-contract-"));
  process.env.VOXIS_SQLITE_PATH = path.join(tempDir, "persona-contract.sqlite");

  const database = await import("../db/db.js");
  db = database.default;
  ({ createPersonality, getPersonalityById, updatePersonality } = await import("../models/personalityModel.js"));
});

afterAll(() => {
  db?.close();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
  delete process.env.VOXIS_SQLITE_PATH;
});

describe("persona SQL round-trip fidelity", () => {
  it("preserves explicit zero expression values across create, reload, update, and reload", () => {
    const created = createPersonality({
      name: "Contract Fixture",
      description: "Disposable isolated test fixture.",
      traits: [],
      quirks: [],
      mood: "calm",
      systemPrompt: "",
      sourceQuery: "test",
      sourceUrls: [],
      researchSummary: "",
      speechStyle: "",
      notablePhrases: [],
      researchSources: [],
      voiceProfile: {},
      behaviorRules: [],
      goals: [],
      values: [],
      creativeContext: "default",
      narrativeMode: false,
      moodBaseline: { valence: 0, arousal: 0, dominance: 0 },
      moodState: { valence: 0, arousal: 0, dominance: 0 },
      moodSensitivity: 0.1,
      expressionProfile: {},
      bigFiveProfile: {},
      alignmentProfile: {},
      responseFocusProfile: { defaultLens: "balanced", lenses: [] },
      expressionStyle: { interruptionRate: 0, quirkDensity: 0, energyScore: 0, rules: [] },
      stateFlaws: {},
      vocalMannerisms: { frequency: 0, sfxFrequency: 0, sfxEarlyOffset: 0, items: [], sfxTags: [] },
      ownerId: 777001,
    });

    const firstReload = getPersonalityById(created.id);
    expect(firstReload.expressionStyle.interruptionRate).toBe(0);
    expect(firstReload.expressionStyle.quirkDensity).toBe(0);
    expect(firstReload.expressionStyle.energyScore).toBe(0);
    expect(firstReload.moodSensitivity).toBe(0.1);
    expect(firstReload.vocalMannerisms.frequency).toBe(0);
    expect(firstReload.vocalMannerisms.sfxFrequency).toBe(0);
    expect(firstReload.vocalMannerisms.sfxEarlyOffset).toBe(0);

    updatePersonality(created.id, {
      ...firstReload,
      expressionStyle: { ...firstReload.expressionStyle, interruptionRate: 0 },
      moodSensitivity: 0.1,
    });

    const secondReload = getPersonalityById(created.id);
    expect(secondReload.expressionStyle.interruptionRate).toBe(0);
    expect(secondReload.moodSensitivity).toBe(0.1);
  });
});
