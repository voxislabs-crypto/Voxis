import { describe, expect, it } from "vitest";

import { buildWebSearchPromptSection, isWebSearchIntent } from "../services/webSearchService.js";

describe("web search intent", () => {
  it("treats websites as search questions and leaves local file questions alone", () => {
    expect(isWebSearchIntent("what is on https://www.unomaha.edu")).toBe(true);
    expect(isWebSearchIntent("check https://www.google.com/s2/favicons?domain=https://www.sbir.gov&sz=32")).toBe(true);
    expect(isWebSearchIntent("look at opportunity.nebraska.gov")).toBe(true);
    expect(isWebSearchIntent("read X:\\Voxis\\README.md")).toBe(false);
    expect(isWebSearchIntent("hey how are you")).toBe(false);
  });

  it("tells the persona that returned sources came from web search", () => {
    const section = buildWebSearchPromptSection({
      query: "sbir",
      results: [{ title: "SBIR", snippet: "Small business grants", url: "https://www.sbir.gov" }],
    });
    expect(section).toContain("You have web search.");
    expect(section).toContain("https://www.sbir.gov");
    expect(section).toContain("Do not look for these addresses on the local drive.");
  });

  it("says when a lookup ran and found nothing", () => {
    const section = buildWebSearchPromptSection({ query: "https://www.sbir.gov", results: [] });
    expect(section).toContain("returned no usable sources");
    expect(section).toContain("Do not look for that website on the local drive.");
    expect(buildWebSearchPromptSection(null)).toBe("");
    expect(buildWebSearchPromptSection({ query: "sbir", results: [], disabled: true })).toBe("");
  });
});
