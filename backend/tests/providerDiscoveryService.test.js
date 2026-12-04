import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { afterEach, beforeEach, vi } from "vitest";

describe("providerDiscoveryService", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects obvious provider and API key mismatches before probing", async () => {
    const { fetchProviderModels } = await import("../services/providerDiscoveryService.js");

    await expect(
      fetchProviderModels({
        providerId: "openrouter",
        apiKey: "xai-test-key",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("Grok"),
    });
  });

  it("lists ModelScope and NVIDIA as connectable LLM providers", async () => {
    const { listSupportedProviders, resolveProviderConfig } = await import("../services/providerDiscoveryService.js");
    const providers = listSupportedProviders();

    expect(providers).toEqual(expect.arrayContaining([
      {
        id: "modelscope",
        name: "ModelScope",
        baseUrl: "https://api-inference.modelscope.cn/v1",
        freeLabel: "free",
      },
      {
        id: "nvidia",
        name: "NVIDIA",
        baseUrl: "https://integrate.api.nvidia.com/v1",
        freeLabel: "free models",
      },
    ]));
    expect(resolveProviderConfig("modelscope")).toMatchObject({ auth: "bearer", modelsPath: "/models" });
    expect(resolveProviderConfig("nvidia")).toMatchObject({ auth: "bearer", modelsPath: "/models" });
  });

  it("labels providers that offer a free catalog or free models", async () => {
    const { listSupportedProviders } = await import("../services/providerDiscoveryService.js");
    const providers = listSupportedProviders();
    const labelFor = (id) => providers.find((provider) => provider.id === id)?.freeLabel;

    expect(labelFor("ollama")).toBe("free");
    expect(labelFor("modelscope")).toBe("free");
    expect(labelFor("groq")).toBe("free models");
    expect(labelFor("openrouter")).toBe("free models");
    expect(labelFor("together")).toBe("free models");
    expect(labelFor("nvidia")).toBe("free models");
    expect(labelFor("openai")).toBeUndefined();
    expect(labelFor("grok")).toBeUndefined();
    expect(labelFor("mistral")).toBeUndefined();
    expect(labelFor("anthropic")).toBeUndefined();
  });

  it("marks free models from catalog pricing and explicit free flags", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        data: [
          { id: "Qwen/Qwen3-30B", name: "Qwen3 30B" },
          { id: "vendor/priced-free-name", name: "Freedom 70B", pricing: { prompt: "0.2", completion: "0.2" } },
          { id: "vendor/zero-price", name: "Zero Price", pricing: { input: "0", output: "0" } },
          { id: "nvidia/nemotron", name: "Nemotron", free_endpoint: true },
          { id: "nvidia/download-only", name: "Download Only" },
        ],
      }),
    });

    const { fetchProviderModels } = await import("../services/providerDiscoveryService.js");
    const modelscope = await fetchProviderModels({
      providerId: "modelscope",
      apiKey: "ms-test-token",
      baseUrl: "https://api-inference.modelscope.cn/v1",
    });
    expect(modelscope.models.map((model) => [model.id, model.isFree])).toEqual([
      ["Qwen/Qwen3-30B", true],
      ["vendor/priced-free-name", false],
      ["vendor/zero-price", true],
      ["nvidia/nemotron", true],
      ["nvidia/download-only", true],
    ]);

    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        data: [
          { id: "nvidia/nemotron", name: "Nemotron", tags: ["Free Endpoint"] },
          { id: "nvidia/download-only", name: "Download Only" },
          { id: "vendor/not-free", name: "Paid Model", pricing: { prompt: "1" } },
        ],
      }),
    });
    const nvidia = await fetchProviderModels({
      providerId: "nvidia",
      apiKey: "nvapi-test",
      baseUrl: "https://integrate.api.nvidia.com/v1",
    });
    expect(nvidia.models.map((model) => [model.id, model.isFree])).toEqual([
      ["nvidia/nemotron", true],
      ["nvidia/download-only", false],
      ["vendor/not-free", false],
    ]);
  });

  it("supports keyless Ollama model discovery", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        data: [
          { id: "llama3.2:latest" },
          { id: "qwen2.5:latest" },
        ],
      }),
    });

    const { fetchProviderModels } = await import("../services/providerDiscoveryService.js");
    const result = await fetchProviderModels({
      providerId: "ollama",
      apiKey: "",
      baseUrl: "http://127.0.0.1:11434/v1",
    });

    expect(result.provider).toBe("ollama");
    expect(result.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(result.models.length).toBeGreaterThan(0);
  });

  it("preserves explicit provider model input modalities for capability resolution", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        data: [{
          id: "vendor/vision-model",
          architecture: { input_modalities: ["text", "image"] },
        }],
      }),
    });

    const { fetchProviderModels } = await import("../services/providerDiscoveryService.js");
    const result = await fetchProviderModels({
      providerId: "openrouter",
      apiKey: "sk-or-v1-test",
      baseUrl: "https://openrouter.ai/api/v1",
    });

    expect(result.models[0]).toMatchObject({
      id: "vendor/vision-model",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:openrouter",
      capabilityConfidence: "high",
    });
    expect(result.models[0].capabilityVerifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("retains the full aggregator catalog instead of truncating late-sorting models", async () => {
    const data = Array.from({ length: 472 }, (_, index) => ({
      id: `vendor/model-${index}`,
      architecture: { input_modalities: ["text", "image"] },
    }));

    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({ data }),
    });

    const { fetchProviderModels } = await import("../services/providerDiscoveryService.js");
    const result = await fetchProviderModels({
      providerId: "openrouter",
      apiKey: "sk-or-v1-test",
      baseUrl: "https://openrouter.ai/api/v1",
    });

    expect(result.models).toHaveLength(472);
    expect(result.models[471]).toMatchObject({
      id: "vendor/model-471",
      inputModalities: ["text", "image"],
      capabilitySource: "provider_api:openrouter",
    });
  });

  it("reads installed model names from an Ollama manifests folder", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "voxis-ollama-"));
    const manifests = path.join(root, "manifests", "registry.ollama.ai");
    await mkdir(path.join(manifests, "library", "llama3.1"), { recursive: true });
    await mkdir(path.join(manifests, "library", "qwen2.5"), { recursive: true });
    await mkdir(path.join(manifests, "mannix", "llama3.1-8b-lexi"), { recursive: true });
    await writeFile(path.join(manifests, "library", "llama3.1", "8b"), "{}");
    await writeFile(path.join(manifests, "library", "qwen2.5", "7b"), "{}");
    await writeFile(path.join(manifests, "mannix", "llama3.1-8b-lexi", "q4_k_m"), "{}");

    try {
      const { listInstalledOllamaModels } = await import("../services/providerDiscoveryService.js");
      const installed = listInstalledOllamaModels({ roots: [root] });
      expect(installed.models.map((model) => model.id)).toEqual([
        "llama3.1:8b",
        "mannix/llama3.1-8b-lexi:q4_k_m",
        "qwen2.5:7b",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});