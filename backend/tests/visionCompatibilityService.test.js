import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertVisionCompatibility,
  getVisionSupport,
  hasVisionInput,
} from "../services/visionCompatibilityService.js";
import {
  clearVisionCapabilityCache,
  resolveVisionCapability,
} from "../services/visionCapabilityResolver.js";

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
  beforeEach(() => {
    clearVisionCapabilityCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("accepts models verified by the local registry or official provider catalogs", () => {
    expect(getVisionSupport({ provider: "openai", model: "gpt-4o-mini" })).toBe("supported");
    expect(getVisionSupport({ provider: "openai", model: "gpt-6.2-astra" })).toBe("supported");
    expect(getVisionSupport({ provider: "anthropic", model: "claude-sonnet-5-5" })).toBe("supported");
    expect(getVisionSupport({ provider: "google", model: "gemini-4-hydrogen" })).toBe("supported");
    expect(getVisionSupport({ provider: "ollama", model: "gemma4" })).toBe("supported");
    expect(getVisionSupport({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    })).toBe("supported");

    expect(() => assertVisionCompatibility(
      { provider: "openai", model: "gpt-4o-mini" },
      imageMessages(),
    )).not.toThrow();

    expect(resolveVisionCapability({ provider: "openai", model: "gpt-4o-mini" })).toMatchObject({
      capability: "supported",
      verificationSource: "local_verified_registry",
      confidence: "high",
      sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o-mini",
    });
    expect(resolveVisionCapability({
      provider: "openai",
      model: "gpt-4o-mini",
      models: [{ id: "gpt-4o-mini", inputModalities: ["text"] }],
    }).verificationSource).toBe("local_verified_registry");
  });

  it("resolves explicit provider API modalities and caches their verified records", () => {
    const config = {
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "vendor/new-model",
      models: [{
        id: "vendor/new-model",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openrouter",
        capabilityConfidence: "high",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
      }],
    };

    const first = resolveVisionCapability(config);
    const second = resolveVisionCapability(config);

    expect(first).toMatchObject({
      capability: "supported",
      verificationSource: "provider_api:openrouter",
      confidence: "high",
    });
    expect(first.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(second).toEqual(first);
  });

  it("trusts explicit xAI provider metadata only from the official Grok endpoint", () => {
    const metadata = {
      id: "grok-vision-test",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:grok",
      capabilityConfidence: "high",
      capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
    };

    expect(resolveVisionCapability({
      provider: "grok",
      baseUrl: "https://api.x.ai/v1",
      model: "grok-vision-test",
      models: [metadata],
    })).toMatchObject({
      capability: "supported",
      verificationSource: "provider_api:grok",
    });

    expect(resolveVisionCapability({
      provider: "grok",
      baseUrl: "https://grok-proxy.example.test/v1",
      model: "grok-vision-test",
      models: [metadata],
    })).toMatchObject({
      capability: "unknown",
      verificationSource: "no_verified_source",
    });
  });

  it("trusts NVIDIA image metadata only from NVIDIA's official inference endpoint", () => {
    const metadata = {
      id: "nvidia/vision-model",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:nvidia",
      capabilityConfidence: "high",
      capabilityVerifiedAt: "2026-12-04T06:00:00.000Z",
    };

    expect(resolveVisionCapability({
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "nvidia/vision-model",
      models: [metadata],
    })).toMatchObject({
      provider: "nvidia",
      capability: "supported",
      verificationSource: "provider_api:nvidia",
    });

    expect(resolveVisionCapability({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "nvidia/vision-model",
      models: [metadata],
    })).toMatchObject({ capability: "supported" });

    expect(resolveVisionCapability({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com.attacker.test/v1",
      model: "nvidia/vision-model",
      models: [metadata],
    })).toMatchObject({
      capability: "unknown",
      verificationSource: "no_verified_source",
    });

    expect(resolveVisionCapability({
      provider: "nvidia",
      baseUrl: "https://proxy.example.test/v1",
      model: "nvidia/vision-model",
      models: [metadata],
    })).toMatchObject({
      capability: "unknown",
      verificationSource: "no_verified_source",
    });
  });

  it("verifies Nemotron 3.5 Super VL from NVIDIA's official model documentation", () => {
    const config = {
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    };

    expect(resolveVisionCapability(config)).toMatchObject({
      provider: "nvidia",
      modelId: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      capability: "supported",
      verificationSource: "official_provider_documentation",
      confidence: "high",
      sourceUrl: "https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3_5-super-vl-120b-a12b",
    });
    expect(() => assertVisionCompatibility(config, imageMessages())).not.toThrow();
    expect(resolveVisionCapability({
      ...config,
      baseUrl: "https://nvidia-proxy.example.test/v1",
    })).toMatchObject({
      capability: "unknown",
      verificationSource: "no_verified_source",
    });
  });

  it("lets explicit provider metadata override the official catalog", () => {
    expect(resolveVisionCapability({
      provider: "openai",
      model: "gpt-6.2-astra",
      models: [{
        id: "gpt-6.2-astra",
        inputModalities: ["text"],
        capabilitySource: "provider_api:openai",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
      }],
    })).toMatchObject({
      capability: "unsupported",
      verificationSource: "provider_api:openai",
    });
  });

  it("rejects explicit text-only provider metadata with an actionable error", () => {
    const textOnlyConfigs = [
      {
        provider: "openai",
        model: "gpt-3.5-turbo",
        models: [{
          id: "gpt-3.5-turbo",
          inputModalities: ["text"],
          capabilitySource: "provider_api:openai",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        }],
      },
      {
        provider: "google",
        model: "gemma-3-27b-it",
        models: [{
          id: "gemma-3-27b-it",
          supportsVision: false,
          capabilitySource: "provider_api:google",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        }],
      },
      {
        provider: "openrouter",
        model: "meta-llama/llama-3.3-8b-instruct:free",
        models: [{
          id: "meta-llama/llama-3.3-8b-instruct:free",
          inputModalities: ["text"],
          capabilitySource: "provider_api:openrouter",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        }],
      },
      {
        baseUrl: "https://openrouter.ai/api/v1",
        model: "meta-llama/llama-3.3-8b-instruct:free",
        models: [{
          id: "meta-llama/llama-3.3-8b-instruct:free",
          inputModalities: ["text"],
          capabilitySource: "provider_api:openrouter",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        }],
      },
    ];

    for (const config of textOnlyConfigs) {
      expect(getVisionSupport(config)).toBe("unsupported");
      expect(() => assertVisionCompatibility(config, imageMessages())).toThrowError(
        /verified not to accept image inputs/,
      );
    }

    try {
      assertVisionCompatibility(textOnlyConfigs[0], imageMessages());
    } catch (error) {
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe("VISION_UNSUPPORTED");
      expect(error.isVisionUnsupported).toBe(true);
      expect(error.visionSupport).toBe("unsupported");
      expect(error.message).toContain("No images were sent.");
      expect(error.message).toContain("select a vision-capable model for this provider");
    }
  });

  it("never authorizes a model from its name alone", () => {
    const unknownConfigs = [
      { provider: "groq", model: "llama-3.3-70b-versatile" },
      { provider: "ollama", model: "llama3.1:8b" },
      { provider: "custom", baseUrl: "https://example.test/v1", model: "gpt-4o" },
      { provider: "openai", model: "mystery-model" },
      { provider: "openrouter", model: "openai/gpt-4o" },
    ];

    for (const config of unknownConfigs) {
      expect(getVisionSupport(config)).toBe("unknown");
      expect(() => assertVisionCompatibility(config, imageMessages())).toThrowError(
        /Vision compatibility .* is not verified/,
      );
    }

    expect(resolveVisionCapability({ provider: "openai", model: "gpt-4.1-preview-new" }))
      .toMatchObject({
        capability: "unknown",
        verificationSource: "model_name_heuristic",
        confidence: "low",
        hint: "possible_vision",
        verifiedAt: null,
      });
  });

  it("does not authorize stale provider capability metadata", () => {
    expect(resolveVisionCapability({
      provider: "openrouter",
      model: "vendor/old-model",
      models: [{
        id: "vendor/old-model",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openrouter",
        capabilityVerifiedAt: "2020-01-01T00:00:00.000Z",
      }],
    })).toMatchObject({
      capability: "unknown",
      verificationSource: "no_verified_source",
    });
  });

  it("does not apply official model records to custom-compatible endpoints", () => {
    expect(getVisionSupport({
      provider: "openai",
      baseUrl: "https://proxy.example.test/v1",
      model: "gpt-4o-mini",
    })).toBe("unknown");

    expect(getVisionSupport({
      provider: "openai",
      baseUrl: "https://proxy.example.test/v1",
      model: "proxy/vision-model",
      models: [{
        id: "proxy/vision-model",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openai",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
      }],
    })).toBe("unknown");
  });

  it("expires bundled verification records instead of trusting them indefinitely", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-07-01T00:00:00.000Z"));

    expect(resolveVisionCapability({ provider: "openai", model: "gpt-4o-mini" }))
      .toMatchObject({
        capability: "unknown",
        verificationSource: "model_name_heuristic",
        hint: "possible_vision",
      });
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
