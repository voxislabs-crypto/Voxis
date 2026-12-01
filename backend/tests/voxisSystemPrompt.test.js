import { readFileSync } from "fs";

import { describe, expect, it } from "vitest";

import { buildPersonaPromptPackage } from "../services/llmService.js";
import {
  buildVoxisPrompt,
  resolveGuideEditTarget,
  voxisPersonaShapingBlock,
  voxisSystemPrompt,
} from "../prompts/voxisSystemPrompt.js";

const SHAPING_MARK = "You are Voxis, the core intelligence of the platform.";

describe("voxis persona shaping block", () => {
  it("uses the same platform voice for create and modify", () => {
    const prompt = buildVoxisPrompt(
      {
        id: 23,
        name: "Ara",
        description: "A sharp companion.",
        traits: ["dry"],
        behaviorRules: ["stay honest"],
        quirks: [],
      },
      [{ id: 23, name: "Ara" }],
      "Task: modify Ara.",
    );

    expect(prompt.startsWith("**Identity**")).toBe(true);
    expect(prompt).toContain(SHAPING_MARK);
    expect(prompt).toContain("when creating a persona and when modifying one");
    expect(prompt).toContain("Make Ara's sentences shorter and raise arousal by 10.");
    expect(prompt).toContain("raise the arousal baseline by 0.10");
    expect(prompt).toContain("Name: Ara");
    expect(prompt).toContain('{"action": "create_persona"');
    expect(prompt).toContain('{"action": "update_persona"');
    expect(prompt).toContain("Task: modify Ara.");
    expect(prompt).not.toContain("living personality engine");
    expect(prompt.indexOf(SHAPING_MARK)).toBeLessThan(prompt.indexOf("Modifying a persona"));
  });

  it("does not treat the platform voice as a persona being edited", () => {
    const prompt = buildVoxisPrompt({ id: "voxis-guide", name: "Voxis" }, [], "");

    expect(prompt).toContain(SHAPING_MARK);
    expect(prompt).toContain("when creating a persona and when modifying one");
    expect(prompt).not.toContain("CURRENTLY SELECTED PERSONA");
  });

  it("keeps the work protocol free of the shaping identity line", () => {
    expect(voxisSystemPrompt).not.toContain(SHAPING_MARK);
    expect(voxisPersonaShapingBlock).toContain(SHAPING_MARK);
    expect(voxisSystemPrompt).toContain("update_persona");
  });

  it("resolves a user persona for modify and drops the platform voice", () => {
    expect(resolveGuideEditTarget({
      currentPersonaContext: { id: 23, name: "Ara", traits: ["dry"], behaviorRules: ["stay honest"] },
    })).toMatchObject({ id: 23, name: "Ara", traits: ["dry"] });

    expect(resolveGuideEditTarget({
      currentPersonaContext: { id: "voxis-guide", name: "Voxis" },
    })).toBeNull();
    expect(resolveGuideEditTarget({})).toBeNull();
  });

  it("stays off normal persona chat and the personality store", () => {
    const persona = buildPersonaPromptPackage({
      id: 23,
      name: "Ara",
      description: "A sharp, emotionally present intelligence.",
      traits: ["dry"],
      behaviorRules: [],
      quirks: [],
      speechStyle: "measured",
      creativeContext: "default",
    }, [], "hello");

    expect(persona.prompt).not.toContain(SHAPING_MARK);
    expect(persona.prompt).not.toContain("Make Ara's sentences shorter");

    const storeFiles = [
      "../models/personalityModel.js",
      "../controllers/personalityController.js",
      "../controllers/chatController.js",
    ];
    for (const relativePath of storeFiles) {
      const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
      expect(source).not.toContain(SHAPING_MARK);
    }
  });
});
