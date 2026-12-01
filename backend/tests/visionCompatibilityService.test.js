import { describe, expect, it } from "vitest";

import {
  assertVisionCompatibility,
  getVisionSupport,
  hasVisionInput,
} from "../services/visionCompatibilityService.js";

function imageMessages(text = "What is in this image?") {
  return [
    { role: "system", content: "System instructions" },
    {
      role: "user",
      content: [
        { type: "text", text },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    },
  ];
}

const textOnlyMessages = [{ role: "user", content: "Hello" }];

describe("visionCompatibilityService", () => {
  it("accepts explicitly vision-capable models", () => {
    expect(getVisionSupport({ provider: "openai", model: "gpt-4o-mini" })).toBe("supported");
    expect(getVisionSupport({ provider: "openrouter", model: "openai/gpt-4o" })).toBe("supported");
    expect(getVisionSupport({ provider: "ollama", model: "llava:latest" })).toBe("supported");
    expect(getVisionSupport({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    })).toBe("supported");

    expect(() => assertVisionCompatibility(
      { provider: "openai", model: "gpt-4o-mini" },
      imageMessages(),
    )).not.toThrow();
  });

  it("rejects explicitly text-only models with an actionable error", () => {
    const textOnlyConfigs = [
      { provider: "openai", model: "gpt-3.5-turbo" },
      { provider: "google", model: "gemma-3-27b-it" },
      { provider: "openrouter", model: "meta-llama/llama-3.3-8b-instruct:free" },
      {
        baseUrl: "https://openrouter.ai/api/v1",
        model: "meta-llama/llama-3.3-8b-instruct:free",
      },
    ];

    for (const config of textOnlyConfigs) {
      expect(getVisionSupport(config)).toBe("unsupported");
      expect(() => assertVisionCompatibility(config, imageMessages())).toThrowError(
        /text-only and cannot process image inputs/,
      );
    }

    try {
      assertVisionCompatibility({ provider: "openai", model: "gpt-3.5-turbo" }, imageMessages());
    } catch (error) {
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe("VISION_UNSUPPORTED");
      expect(error.isVisionUnsupported).toBe(true);
      expect(error.visionSupport).toBe("unsupported");
      expect(error.message).toContain("No images were sent.");
      expect(error.message).toContain("select a vision-capable model for this provider");
    }
  });

  it("rejects unknown vision capability conservatively", () => {
    const unknownConfigs = [
      { provider: "groq", model: "llama-3.3-70b-versatile" },
      { provider: "ollama", model: "llama3.1:8b" },
      { provider: "custom", baseUrl: "https://example.test/v1", model: "gpt-4o" },
      { provider: "openai", model: "mystery-model" },
    ];

    for (const config of unknownConfigs) {
      expect(getVisionSupport(config)).toBe("unknown");
      expect(() => assertVisionCompatibility(config, imageMessages())).toThrowError(
        /Vision compatibility .* is unknown/,
      );
    }
  });

  it("leaves text-only requests unaffected on every model", () => {
    expect(hasVisionInput(textOnlyMessages)).toBe(false);
    expect(assertVisionCompatibility(
      { provider: "openai", model: "gpt-3.5-turbo" },
      textOnlyMessages,
    )).toEqual({ ok: true, support: "not_required" });
    expect(assertVisionCompatibility(
      { provider: "google", model: "gemma-3-27b-it" },
      textOnlyMessages,
    )).toEqual({ ok: true, support: "not_required" });
  });
});
