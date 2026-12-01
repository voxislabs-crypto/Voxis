import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const settings = new Map();
  return {
    settings,
    db: {
      prepare() {
        return {
          run(key, value) {
            settings.set(key, value);
          },
          get(key) {
            const value = settings.get(key);
            return value ? { value } : undefined;
          },
        };
      },
    },
  };
});

vi.mock("../db/db.js", () => ({ default: mocks.db }));

const { getLlmRuntimeConfig, setLlmRuntimeConfig } = await import("../models/settingsModel.js");

describe("vision capability settings metadata", () => {
  beforeEach(() => {
    mocks.settings.clear();
  });

  it("preserves verified provider capability metadata in the selected model catalog", () => {
    setLlmRuntimeConfig({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test-key",
      model: "vendor/vision-model",
      models: [{
        id: "vendor/vision-model",
        name: "Vision model",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openrouter",
        capabilityConfidence: "high",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        untrustedExtra: "discard this",
      }],
    });

    expect(getLlmRuntimeConfig().models[0]).toMatchObject({
      id: "vendor/vision-model",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:openrouter",
      capabilityConfidence: "high",
      capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
    });
    expect(getLlmRuntimeConfig().models[0]).not.toHaveProperty("untrustedExtra");
  });

  it("retains aggregator-sized catalogs so late-sorting models keep capability metadata", () => {
    const models = Array.from({ length: 472 }, (_, index) => ({
      id: `vendor/model-${index}`,
      name: `Model ${index}`,
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:openrouter",
      capabilityConfidence: "high",
      capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
    }));

    setLlmRuntimeConfig({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test-key",
      model: "vendor/model-471",
      models,
    });

    const config = getLlmRuntimeConfig();
    expect(config.models).toHaveLength(472);
    expect(config.models[471]).toMatchObject({
      id: "vendor/model-471",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:openrouter",
    });
  });
});
