import { describe, expect, it, vi } from "vitest";

vi.mock("../services/preferencesService.js", () => ({
  extractUserEmotionalPreferences: () => [],
}));

vi.mock("../services/memoryCandidateService.js", () => ({
  stageMemoryCandidate: vi.fn(),
}));

const { buildUserMemoryPromptSection, extractUserMemoriesFromMessage } = await import(
  "../services/userMemoryService.js"
);

describe("user identity memory", () => {
  it("extracts a user's explicit name as a high-priority identity memory", () => {
    expect(extractUserMemoriesFromMessage("My name is Kai, and I'm testing the live call.")).toContainEqual({
      memoryType: "identity",
      content: "User's name is Kai",
      importance: 10,
      provenanceClass: "explicit",
    });
  });

  it("stages a call-me correction as identity memory", () => {
    expect(extractUserMemoriesFromMessage("Actually, call me Kai.")).toContainEqual({
      memoryType: "identity",
      content: "User's name is Kai",
      importance: 10,
      provenanceClass: "explicit",
    });
  });

  it("labels inferred user memories as not user-verified in prompt context", () => {
    const prompt = buildUserMemoryPromptSection([
      {
        memoryType: "emotional_preference",
        content: "User may prefer low-pressure conversations",
        provenanceClass: "inferred",
      },
      {
        memoryType: "preference",
        content: "User prefers concise answers",
        provenanceClass: "explicit",
      },
    ]);

    expect(prompt).toContain("[emotional_preference; inferred, not user-verified]");
    expect(prompt).toContain("[preference]");
    expect(prompt).not.toContain("[preference; inferred");
  });

  it("puts explicit identity memories in a distinct prompt section", () => {
    const prompt = buildUserMemoryPromptSection([
      { memoryType: "identity", content: "User's name is Kai" },
      { memoryType: "preference", content: "User likes concise answers" },
    ]);

    expect(prompt).toContain("== USER IDENTITY ==");
    expect(prompt).toContain("User's name is Kai");
    expect(prompt).toContain("== USER CONTEXT ==");
  });
});
