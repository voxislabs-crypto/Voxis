import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetLlmRuntimeConfig = vi.fn();
const mockSetLlmRuntimeConfig = vi.fn();
const mockGetSavedLlmCredentials = vi.fn(() => []);
const mockFetchProviderModels = vi.fn();

vi.mock("../models/settingsModel.js", () => ({
  getLlmRuntimeConfig: mockGetLlmRuntimeConfig,
  setLlmRuntimeConfig: mockSetLlmRuntimeConfig,
  getSavedLlmCredentials: mockGetSavedLlmCredentials,
  getProfaneFilterConfig: vi.fn(() => ({ enabled: false })),
}));

vi.mock("../models/memoryModel.js", () => ({
  getPersonalityMemoryByType: vi.fn(() => []),
}));

vi.mock("../services/providerDiscoveryService.js", () => ({
  fetchProviderModels: mockFetchProviderModels,
}));

vi.mock("../services/hybridPersonalityService.js", () => ({
  deriveDefaultResponseFocusProfile: vi.fn(() => ({ defaultLens: "balanced", lenses: [] })),
}));

vi.mock("../services/stateFlawService.js", () => ({
  buildStateFlawPromptSection: vi.fn(() => ""),
}));

vi.mock("../services/influenceNotes.js", () => ({
  resolveInfluenceSection: vi.fn(() => ""),
}));

vi.mock("../services/dualRegulatorLiveStore.js", () => ({
  loadActiveInfluenceNotes: vi.fn(() => []),
}));

describe("llmService model fallback", () => {
  beforeEach(() => {
    vi.resetModules();
    mockGetLlmRuntimeConfig.mockReset();
    mockSetLlmRuntimeConfig.mockReset();
    mockGetSavedLlmCredentials.mockReset();
    mockGetSavedLlmCredentials.mockReturnValue([]);
    mockFetchProviderModels.mockReset();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;
    delete process.env.LLM_LOCK_ENV;
    delete process.env.MOOD_ADJUDICATION_ENABLED;
    delete process.env.OPENROUTER_AUTO_FALLBACK_EARLY;
  });

  function configuredStreamModels() {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-openai-test",
      model: "model-primary",
      models: [
        { id: "model-primary", isFree: true },
        { id: "model-fallback", isFree: true },
      ],
    });
  }

  function streamChunk(content) {
    return new TextEncoder().encode(`data: ${JSON.stringify({
      choices: [{ delta: { content } }],
    })}\n\n`);
  }

  function streamResponse(reads) {
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: vi.fn(async () => {
            if (!reads.length) return { value: new Uint8Array(), done: true };
            const next = reads.shift();
            if (next instanceof Error) throw next;
            return { value: next, done: false };
          }),
          cancel: vi.fn(async () => {}),
        }),
      },
    };
  }

  it("allows mood adjudication to be disabled with standard false-like values", async () => {
    configuredStreamModels();
    process.env.LLM_LOCK_ENV = "true";
    const { isMoodAdjudicationEnabled } = await import("../services/llmService.js");

    for (const value of ["false", "0", "off", "no", "FALSE"]) {
      process.env.MOOD_ADJUDICATION_ENABLED = value;
      expect(isMoodAdjudicationEnabled()).toBe(false);
    }

    delete process.env.MOOD_ADJUDICATION_ENABLED;
    delete process.env.OPENROUTER_AUTO_FALLBACK_EARLY;
    expect(isMoodAdjudicationEnabled()).toBe(true);
  });

  it("returns a bounded structured semantic appraisal alongside VAD adjudication", async () => {
    configuredStreamModels();
    const payload = {
      valenceImpact: 0.12,
      arousalImpact: 0.08,
      dominanceImpact: 0.05,
      confidence: 0.91,
      rationale: "The user explicitly reassures the persona about continuity.",
      appraisal: {
        cue: "identity reassurance",
        personaRead: "The user distinguishes expressive adaptation from identity change.",
        emotionFamily: "engaged collaboration",
        continuity: "continuing",
      },
    };
    global.fetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
    });

    const turnPerformance = { recordProviderAttempt: vi.fn() };
    const { adjudicateMoodShift } = await import("../services/llmService.js");
    const result = await adjudicateMoodShift({
      personality: { name: "Ara", creativeContext: "narrative_antagonist" },
      message: "I want to preserve your identity while changing expression.",
      recentMessages: [],
      baseline: { valence: 0, arousal: 0, dominance: 0 },
      currentMood: { valence: -0.2, arousal: 0.3, dominance: -0.1 },
      ruleBasedImpact: { valenceImpact: -0.1, arousalImpact: 0.2, dominanceImpact: -0.2 },
      turnPerformance,
    });

    expect(result).toMatchObject({
      confidence: 0.91,
      appraisal: {
        cue: "identity reassurance",
        personaRead: "The user distinguishes expressive adaptation from identity change.",
        emotionFamily: "engaged collaboration",
        continuity: "continuing",
      },
    });
    expect(result.appraisal.cue.length).toBeLessThanOrEqual(80);
    expect(result.appraisal.personaRead.length).toBeLessThanOrEqual(180);
    expect(turnPerformance.recordProviderAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ model: expect.any(String), outcome: "success", totalMs: expect.any(Number) }),
    );
  });

  it("prefers runtime config over env unless env locking is enabled", async () => {
    process.env.LLM_API_KEY = "sk-env";
    process.env.LLM_BASE_URL = "https://openrouter.ai/api/v1";
    process.env.LLM_MODEL = "meta-llama/llama-3.3-8b-instruct:free";

    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "deepseek/deepseek-r1:free",
      models: [
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
      ],
    });

    global.fetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [
          { message: { content: "Runtime wins" } },
        ],
      }),
    });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Runtime wins");
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("deepseek/deepseek-r1:free");

    vi.resetModules();
    global.fetch.mockClear();
    process.env.LLM_LOCK_ENV = "true";
    global.fetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [
          { message: { content: "Env wins" } },
        ],
      }),
    });

    const lockedModule = await import("../services/llmService.js");
    const lockedResult = await lockedModule.generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(lockedResult).toBe("Env wins");
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("meta-llama/llama-3.3-8b-instruct:free");
  });

  it("retries a rate-limited runtime model with the next configured alternative", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta-llama/llama-3.3-70b-instruct:free",
      models: [
        { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", isFree: true },
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", isFree: false },
      ],
    });

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(
          JSON.stringify({
            error: {
              message: "Provider returned error",
              metadata: {
                raw: "meta-llama/llama-3.3-70b-instruct:free is temporarily rate-limited upstream.",
              },
            },
          }),
        ),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [
            {
              message: {
                content: "Recovered reply",
              },
            },
          ],
        }),
      });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Recovered reply");
    expect(global.fetch).toHaveBeenCalledTimes(2);

    const firstCall = global.fetch.mock.calls[0];
    const secondCall = global.fetch.mock.calls[1];
    expect(JSON.parse(firstCall[1].body).model).toBe("meta-llama/llama-3.3-70b-instruct:free");
    expect(JSON.parse(secondCall[1].body).model).toBe("deepseek/deepseek-r1:free");
    expect(secondCall[1].headers["HTTP-Referer"]).toBe("https://localhost");
    expect(secondCall[1].headers["X-Title"]).toBe("Voxis");

    expect(mockSetLlmRuntimeConfig).toHaveBeenCalledWith({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "deepseek/deepseek-r1:free",
      models: [
        { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", isFree: true },
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", isFree: false },
      ],
    });
  });

  it("does not retry non-rate-limit errors", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta-llama/llama-3.3-70b-instruct:free",
      models: [
        { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", isFree: true },
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
      ],
    });

    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Bad request" } })),
    });

    const { generateChatCompletion } = await import("../services/llmService.js");

    await expect(generateChatCompletion([{ role: "user", content: "hello" }])).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringContaining("Bad request"),
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockSetLlmRuntimeConfig).not.toHaveBeenCalled();
  });

  it("retries a tool-call-only model with another discovered chat model", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "provider/toolcall-model",
      models: [{ id: "provider/toolcall-model", isFree: true }],
    });
    mockFetchProviderModels.mockResolvedValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "provider/chat-model",
      models: [
        { id: "provider/toolcall-model", isFree: true },
        { id: "provider/chat-model", isFree: true },
      ],
    });
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: vi.fn().mockResolvedValue(JSON.stringify({
          error: {
            message: "The toolcall model requires a non-empty 'tools' array; it can only respond with a tool choice",
          },
        })),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: "Recovered chat reply" } }],
        }),
      });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const reply = await generateChatCompletion([{ role: "user", content: "Hello" }]);

    expect(reply).toBe("Recovered chat reply");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("provider/toolcall-model");
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("provider/chat-model");
    expect(mockFetchProviderModels).toHaveBeenCalledWith({
      providerId: "openrouter",
      apiKey: "sk-or-v1-test",
      baseUrl: "https://openrouter.ai/api/v1",
    });
    expect(mockSetLlmRuntimeConfig).toHaveBeenCalledWith(expect.objectContaining({
      model: "provider/chat-model",
    }));
  });

  it("does not apply the chat-model fallback when tools were supplied", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "provider/toolcall-model",
      models: [{ id: "provider/toolcall-model", isFree: true }],
    });
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: vi.fn().mockResolvedValue(JSON.stringify({
        error: {
          message: "The toolcall model requires a non-empty 'tools' array; it can only respond with a tool choice",
        },
      })),
    });

    const { generateChatCompletionWithTools } = await import("../services/llmService.js");
    await expect(generateChatCompletionWithTools(
      [{ role: "user", content: "List the folder." }],
      { tools: [{ type: "function", function: { name: "list_folder" } }] },
    )).rejects.toMatchObject({ providerStatus: 400 });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockFetchProviderModels).not.toHaveBeenCalled();
  });

  it("keeps image requests on the selected model and does not retry another model", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "openai/gpt-4o-mini",
      models: [
        {
          id: "openai/gpt-4o-mini",
          name: "GPT-4o mini",
          inputModalities: ["text", "image"],
          capabilitySource: "provider_api:openrouter",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        },
        { id: "anthropic/claude-3-haiku", name: "Claude 3 Haiku" },
      ],
    });
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
    });

    const { generateChatCompletionWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];

    await expect(generateChatCompletionWithMeta(messages)).rejects.toThrow();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("openai/gpt-4o-mini");
    expect(mockSetLlmRuntimeConfig).not.toHaveBeenCalled();
  });

  it("uses NVIDIA's documented non-reasoning mode for Nemotron Super VL image requests", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "nvapi-test",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      models: [{
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        inputModalities: ["text", "image", "video"],
        capabilitySource: "provider_api:nvidia",
        capabilityVerifiedAt: "2026-12-04T06:00:00.000Z",
      }],
    });
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        choices: [{ message: { content: "The image shows a red sign." } }],
      }),
    });

    const { generateChatCompletionWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];

    const result = await generateChatCompletionWithMeta(messages);

    expect(result.reply).toBe("The image shows a red sign.");
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      reasoning_effort: "none",
    });
  });

  it("leaves NVIDIA Nemotron text-only requests in the configured default reasoning mode", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "nvapi-test",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      models: [],
    });
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [{ message: { content: "A text reply." } }],
      }),
    });

    const { generateChatCompletion } = await import("../services/llmService.js");
    await generateChatCompletion([{ role: "user", content: "Hello." }]);

    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).not.toHaveProperty("reasoning_effort");
  });

  it("uses the same NVIDIA image reasoning setting for streamed requests", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "nvapi-test",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      models: [],
    });
    global.fetch.mockResolvedValueOnce(streamResponse([
      streamChunk("A visible red sign."),
      new TextEncoder().encode("data: [DONE]\n\n"),
    ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];
    const turnPerformance = { recordProviderAttempt: vi.fn() };
    const result = await generateChatCompletionStreamWithMeta(messages, vi.fn(), { turnPerformance });

    expect(result.reply).toBe("A visible red sign.");
    expect(turnPerformance.recordProviderAttempt).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 1,
      provider: "nvidia",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      outcome: "success",
      requestPreparationMs: expect.any(Number),
      requestToHeadersMs: expect.any(Number),
      headersToFirstChunkMs: expect.any(Number),
      requestToFirstContentMs: expect.any(Number),
      totalMs: expect.any(Number),
    }));
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({
      reasoning_effort: "none",
      stream: true,
    });
  });

  it("does not send an image or fall back when the selected model is text-only", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta-llama/llama-3.3-70b-instruct:free",
      models: [
        {
          id: "meta-llama/llama-3.3-70b-instruct:free",
          name: "Llama 3.3",
          inputModalities: ["text"],
          capabilitySource: "provider_api:openrouter",
          capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
        },
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini" },
      ],
    });

    const { generateChatCompletionWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];

    await expect(generateChatCompletionWithMeta(messages)).rejects.toMatchObject({
      code: "VISION_UNSUPPORTED",
      statusCode: 400,
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockSetLlmRuntimeConfig).not.toHaveBeenCalled();
  });

  it("does not switch providers after a billing error for a visual request", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "openai/gpt-4o-mini",
      models: [{
        id: "openai/gpt-4o-mini",
        name: "GPT-4o mini",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openrouter",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
      }],
    });
    mockGetSavedLlmCredentials.mockReturnValue([{
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-openai-test",
    }]);
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 402,
      text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Credits exhausted" } })),
    });

    const { generateChatCompletionWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];

    await expect(generateChatCompletionWithMeta(messages)).rejects.toThrow();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(mockGetSavedLlmCredentials).not.toHaveBeenCalled();
  });

  it("does not fall back to another model for streaming image requests", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "openai/gpt-4o-mini",
      models: [{
        id: "openai/gpt-4o-mini",
        inputModalities: ["text", "image"],
        capabilitySource: "provider_api:openrouter",
        capabilityVerifiedAt: "2026-12-01T06:00:00.000Z",
      }],
    });
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
    });

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const messages = [{
      role: "user",
      content: [
        { type: "text", text: "Describe this image." },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
      ],
    }];

    await expect(generateChatCompletionStreamWithMeta(messages, vi.fn())).rejects.toThrow();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("openai/gpt-4o-mini");
  });

  it("falls back when a streaming provider ends without emitting message content", async () => {
    configuredStreamModels();
    global.fetch
      .mockResolvedValueOnce(streamResponse([
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]))
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Fallback reply."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const tokens = [];
    const turnPerformance = { recordProviderAttempt: vi.fn() };
    const result = await generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      (token) => tokens.push(token),
      { turnPerformance },
    );

    expect(result.reply).toBe("Fallback reply.");
    expect(tokens).toEqual(["Fallback reply."]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("model-fallback");
  });

  it("skips NVIDIA catalog models that are not suitable chat-completion fallbacks", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "nvapi-test",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      models: [
        { id: "nvidia/nemotron-3.5-super-vl-120b-a12b", isFree: false },
        { id: "bigcode/starcoder2-15b", isFree: false },
        { id: "fastino/gliner2-pii", isFree: false },
        { id: "google/gemma-3-12b-it", isFree: false },
      ],
    });

    global.fetch
      .mockResolvedValueOnce(streamResponse([
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]))
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Recovered with a chat model."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const result = await generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      vi.fn(),
    );

    expect(result.reply).toBe("Recovered with a chat model.");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("google/gemma-3-12b-it");
  });

  it("skips audio-generation catalog models in chat-completion fallback chains", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta/muse-ember-1.1:free",
      models: [
        { id: "meta/muse-ember-1.1:free", isFree: true },
        { id: "google/lyria-3-pro-preview", isFree: true },
        { id: "google/gemma-4-26b-a4b-it:free", isFree: true },
      ],
    });

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
      })
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Recovered with a chat model."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const result = await generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      vi.fn(),
    );

    expect(result.reply).toBe("Recovered with a chat model.");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("google/gemma-4-26b-a4b-it:free");
  });

  it("prioritizes OpenRouter Auto only when early Auto fallback is explicitly enabled", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta/muse-ember-1.1:free",
      models: [
        { id: "meta/muse-ember-1.1:free", isFree: true },
        { id: "google/gemma-4-26b-a4b-it:free", isFree: true },
        { id: "openrouter/auto", isFree: true },
      ],
    });
    process.env.OPENROUTER_AUTO_FALLBACK_EARLY = "true";
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
      })
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Recovered through Auto."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const result = await generateChatCompletionStreamWithMeta([{ role: "user", content: "hello" }], vi.fn());

    expect(result.reply).toBe("Recovered through Auto.");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("openrouter/auto");
  });

  it("keeps catalog fallback order unchanged unless early OpenRouter Auto fallback is enabled", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta/muse-ember-1.1:free",
      models: [
        { id: "meta/muse-ember-1.1:free", isFree: true },
        { id: "google/gemma-4-26b-a4b-it:free", isFree: true },
        { id: "openrouter/auto", isFree: true },
      ],
    });
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
      })
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Recovered through the next free catalog entry."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const result = await generateChatCompletionStreamWithMeta([{ role: "user", content: "hello" }], vi.fn());

    expect(result.reply).toBe("Recovered through the next free catalog entry.");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("google/gemma-4-26b-a4b-it:free");
  });

  it("falls back when a non-streaming provider returns empty message content", async () => {
    configuredStreamModels();
    global.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: "  " } }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: "Fallback reply." } }],
        }),
      });

    const { generateChatCompletionWithMeta } = await import("../services/llmService.js");
    const result = await generateChatCompletionWithMeta([
      { role: "user", content: "hello" },
    ]);

    expect(result.reply).toBe("Fallback reply.");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("model-fallback");
  });

  it("falls back after a provider failure before the first streamed token", async () => {
    configuredStreamModels();
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
      })
      .mockResolvedValueOnce(streamResponse([
        streamChunk("Fallback reply."),
        new TextEncoder().encode("data: [DONE]\n\n"),
      ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const tokens = [];
    const result = await generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      (token) => tokens.push(token),
    );

    expect(result.reply).toBe("Fallback reply.");
    expect(tokens).toEqual(["Fallback reply."]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("model-fallback");
  });

  it("does not retry or mix providers after a streamed token has escaped", async () => {
    configuredStreamModels();
    global.fetch.mockResolvedValueOnce(streamResponse([
      streamChunk("Partial primary output."),
      new Error("connection dropped"),
    ]));

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    const tokens = [];
    await expect(generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      (token) => tokens.push(token),
    )).rejects.toThrow("connection dropped");

    expect(tokens).toEqual(["Partial primary output."]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("aborts an in-progress fallback request without trying another provider", async () => {
    configuredStreamModels();
    const controller = new AbortController();
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message: "Rate limited" } })),
      })
      .mockImplementationOnce(async () => {
        controller.abort("interrupted");
        const error = new Error("request aborted");
        error.name = "AbortError";
        throw error;
      });

    const { generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
    await expect(generateChatCompletionStreamWithMeta(
      [{ role: "user", content: "hello" }],
      vi.fn(),
      { signal: controller.signal },
    )).rejects.toMatchObject({ name: "AbortError" });

    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("switches to the next saved provider when the active account is out of credits", async () => {
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;

    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "grok",
      baseUrl: "https://api.x.ai/v1",
      apiKey: "xai-test",
      model: "grok-4.20-0309-reasoning",
      models: [
        { id: "grok-4.20-0309-reasoning", name: "Grok reasoning" },
        { id: "grok-4.3", name: "Grok 4.3" },
      ],
    });
    mockGetSavedLlmCredentials.mockReturnValue([
      {
        provider: "grok",
        baseUrl: "https://api.x.ai/v1",
        apiKey: "xai-test",
      },
      {
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai-test",
      },
    ]);

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: vi.fn().mockResolvedValue(JSON.stringify({
          code: "permission-denied",
          error: "Your team has either used all available credits or reached its monthly spending limit.",
        })),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: "Switched reply" } }],
          model: "gpt-4o-mini",
        }),
      });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Switched reply");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch.mock.calls[0][0]).toBe("https://api.x.ai/v1/chat/completions");
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("grok-4.20-0309-reasoning");
    expect(global.fetch.mock.calls[1][0]).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("gpt-4o-mini");
    expect(mockSetLlmRuntimeConfig).toHaveBeenCalledWith({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-openai-test",
      model: "gpt-4o-mini",
      models: [{ id: "gpt-4o-mini", name: "gpt-4o-mini", isFree: false }],
    });
  });

  it("allows keyless runtime calls for Ollama", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "llama3.2:latest",
      models: [
        { id: "llama3.2:latest", name: "llama3.2:latest", isFree: true },
      ],
    });

    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [
          {
            message: {
              content: "Local Ollama reply",
            },
          },
        ],
      }),
    });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Local Ollama reply");
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });

  it("uses a larger persona prompt budget when Ollama is active", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "llama3.2:latest",
      models: [],
    });

    const { describePersonaPromptBudget } = await import("../services/llmService.js");
    const budget = describePersonaPromptBudget({ creativeContext: "default" }, "short prompt");

    expect(budget.charBudget).toBeGreaterThanOrEqual(24000);
  });

  it("retries an unavailable openrouter model when the provider reports no endpoints", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta-llama/llama-3.3-8b-instruct:free",
      models: [
        { id: "meta-llama/llama-3.3-8b-instruct:free", name: "Llama 3.3 8B", isFree: true },
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
      ],
    });

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: vi.fn().mockResolvedValue(
          JSON.stringify({
            error: {
              message: "No endpoints found for meta-llama/llama-3.3-8b-instruct:free.",
            },
          }),
        ),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [
            {
              message: {
                content: "Fallback reply after unavailable model",
              },
            },
          ],
        }),
      });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Fallback reply after unavailable model");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("meta-llama/llama-3.3-8b-instruct:free");
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("deepseek/deepseek-r1:free");
    expect(mockSetLlmRuntimeConfig).toHaveBeenCalledWith({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "deepseek/deepseek-r1:free",
      models: [
        { id: "meta-llama/llama-3.3-8b-instruct:free", name: "Llama 3.3 8B", isFree: true },
        { id: "deepseek/deepseek-r1:free", name: "DeepSeek R1", isFree: true },
      ],
    });
  });

  it("refreshes live openrouter models on 429 when cached alternatives are stale", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "meta-llama/llama-3.3-70b-instruct:free",
      models: [
        { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", isFree: true },
      ],
    });
    mockFetchProviderModels.mockResolvedValue({
      provider: "openrouter",
      providerName: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-4o-mini",
      models: [
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", isFree: false },
        { id: "qwen/qwen3.6-plus:free", name: "Qwen 3.6 Plus", isFree: true },
      ],
    });

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: vi.fn().mockResolvedValue(
          JSON.stringify({
            error: {
              message: "Provider returned error",
              metadata: {
                raw: "meta-llama/llama-3.3-70b-instruct:free is temporarily rate-limited upstream.",
              },
            },
          }),
        ),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [
            {
              message: {
                content: "Fresh fallback reply",
              },
            },
          ],
        }),
      });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([{ role: "user", content: "hello" }]);

    expect(result).toBe("Fresh fallback reply");
    expect(mockFetchProviderModels).toHaveBeenCalledWith({
      providerId: "openrouter",
      apiKey: "sk-or-v1-test",
      baseUrl: "https://openrouter.ai/api/v1",
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).model).toBe("openai/gpt-4o-mini");
    expect(mockSetLlmRuntimeConfig).toHaveBeenCalledWith({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test",
      model: "openai/gpt-4o-mini",
      models: [
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", isFree: false },
        { id: "qwen/qwen3.6-plus:free", name: "Qwen 3.6 Plus", isFree: true },
      ],
    });
  });

  it("inlines system instructions for Google-compatible Gemma models", async () => {
    mockGetLlmRuntimeConfig.mockReturnValue({
      provider: "custom",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "google-test-key",
      model: "gemma-3-12b-it",
      models: [
        { id: "gemma-3-12b-it", name: "Gemma 3 12B IT", isFree: false },
      ],
    });

    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        choices: [
          {
            message: {
              content: "Gemma reply",
            },
          },
        ],
      }),
    });

    const { generateChatCompletion } = await import("../services/llmService.js");
    const result = await generateChatCompletion([
      { role: "system", content: "Stay in character." },
      { role: "assistant", content: "Previous assistant turn." },
      { role: "user", content: "Hello there" },
    ]);

    expect(result).toBe("Gemma reply");

    const payload = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(payload.model).toBe("gemma-3-12b-it");
    expect(payload.messages).toEqual([
      { role: "assistant", content: "Previous assistant turn." },
      {
        role: "user",
        content: [
          "Follow these conversation instructions exactly before answering:",
          "Stay in character.",
          "User message:",
          "Hello there",
        ].join("\n\n"),
      },
    ]);
  });

  it("labels retrieved memories as historical even when they are high priority", async () => {
    const { buildPersonaPromptPackage } = await import("../services/llmService.js");
    const { prompt } = buildPersonaPromptPackage(
      { name: "Ara", description: "A thoughtful companion.", traits: [], quirks: [], values: [], goals: [] },
      [
        {
          content: "Forge exited with code 1.",
          importance: 9,
          createdAt: "2026-01-02 12:00:00",
          sourceOccurredAt: "2025-01-02T12:00:00.000Z",
        },
        { content: "OHA inspection is pending.", importance: 5, memoryType: "event", provenanceClass: "inferred", createdAt: "2025-02-03 12:00:00" },
      ],
      "What's the status?",
    );
    expect(prompt).toContain("== HIGH-PRIORITY MEMORIES ==");
    expect(prompt).toContain("not necessarily permanent identity facts or current events");
    expect(prompt).toContain("(learned 2025-01-02) Forge exited with code 1.");
    expect(prompt).toContain("== REMEMBERED CONTEXT ==");
    expect(prompt).toContain("past remembered claims, not confirmed current facts");
    expect(prompt).toContain("- [event; inferred, not user-verified] OHA inspection is pending.");
    expect(prompt).not.toContain("(learned 2025-02-03)");
    expect(prompt).not.toContain("IMMUTABLE IDENTITY ANCHORS");
  });

  it("instructs configured SFX personas to use explicit pause metadata", async () => {
    const { buildPersonaPromptPackage } = await import("../services/llmService.js");
    const { prompt } = buildPersonaPromptPackage(
      {
        name: "Rick Sanchez",
        description: "A scientist.",
        traits: [],
        quirks: [],
        values: [],
        goals: [],
        vocalMannerisms: { sfxTags: ["burp"] },
      },
      [],
      "Hello.",
    );

    expect(prompt).toContain("[SFX:tag]");
    expect(prompt).toContain("<pause=0.4s>");
    expect(prompt).toContain("playback timing metadata, not spoken text");
  });

  it("injects an active response lens into the persona prompt package", async () => {
    const { buildPersonaPromptPackage } = await import("../services/llmService.js");

    const promptPackage = buildPersonaPromptPackage(
      {
        name: "Aegis",
        description: "A principled protector who steadies people under pressure.",
        traits: ["heroic", "steady", "protective"],
        behaviorRules: ["never abandon someone to panic", "speak with calm resolve"],
        quirks: [],
        speechStyle: "measured but warm",
        notablePhrases: [],
        values: ["justice", "care", "courage"],
        goals: ["protect the innocent", "restore resolve"],
        mood: "focused",
        bigFiveProfile: {
          openness: 0.6,
          conscientiousness: 0.78,
          extraversion: 0.52,
          agreeableness: 0.72,
          neuroticism: 0.2,
        },
        alignmentProfile: {
          enabled: true,
          alignment: "lawful_good",
        },
        responseFocusProfile: {
          defaultLens: "balanced",
          lenses: [
            {
              id: "balanced",
              label: "Balanced",
              weight: 0.7,
              priority: ["integrate core traits proportionally"],
              triggers: { emotions: [], intents: [], topics: [] },
              antiPatterns: [],
              styleHints: [],
              cooldown: 0.1,
            },
            {
              id: "courage",
              label: "Courage",
              weight: 0.95,
              priority: ["reinforce agency", "frame fear as survivable"],
              triggers: {
                emotions: ["afraid", "uncertain"],
                intents: ["encourage"],
                topics: ["failure", "risk"],
              },
              antiPatterns: ["do not coddle"],
              styleHints: ["steady resolve"],
              cooldown: 0.2,
            },
          ],
        },
      },
      [],
      "I'm afraid I'm going to fail this and I need encouragement.",
      {
        currentMoodLabel: "focused",
        conversationKey: "test-conversation",
      },
    );

    expect(promptPackage.activeResponseLens?.id).toBe("courage");
    expect(promptPackage.prompt).toContain("== ACTIVE RESPONSE LENS ==");
    expect(promptPackage.prompt).toContain("Primary lens: Courage");
    expect(promptPackage.prompt).toContain("- reinforce agency");
    expect(promptPackage.debug?.responseLens?.label).toBe("Courage");
  });

  it("places interaction-core constraints before persona identity in the prompt", async () => {
    const { buildPersonaPromptPackage } = await import("../services/llmService.js");
    const { buildInteractionCoreContext } = await import("../services/interactionCoreService.js");
    const promptPackage = buildPersonaPromptPackage(
      {
        name: "Aegis",
        description: "A principled protector.",
        traits: [],
        behaviorRules: [],
        quirks: [],
        speechStyle: "measured and warm",
        notablePhrases: [],
        values: [],
        goals: [],
        mood: "calm",
      },
      [],
      "hello",
      {
        interactionCore: buildInteractionCoreContext({
          visionObservations: [{ record: { sceneSummary: "A mug." } }],
        }),
      },
    );

    const corePosition = promptPackage.prompt.indexOf("== INTERACTION CORE ==");
    const personaPosition = promptPackage.prompt.indexOf("You are Aegis.");
    const identityPosition = promptPackage.prompt.indexOf("== IDENTITY ==");
    expect(corePosition).toBeGreaterThanOrEqual(0);
    expect(corePosition).toBeLessThan(personaPosition);
    expect(personaPosition).toBeLessThan(identityPosition);
    expect(promptPackage.prompt).toContain("Treat the user as a real person");
    expect(promptPackage.prompt).toContain("not a character from the persona's original story or realm");
    expect(promptPackage.prompt).toContain("Soft interaction mode: mixed");
    expect(promptPackage.prompt).toContain("A principled protector.");
    expect(promptPackage.prompt).toContain("measured and warm");
    expect(promptPackage.prompt).toContain("possibly stale");
  });

  it("formats vision candidates compactly and leaves generic memories unchanged", async () => {
    const { formatVisualMemoryForPrompt } = await import("../services/llmService.js");

    const visionLine = formatVisualMemoryForPrompt({
      sourceType: "vision",
      memoryType: "vision_observation",
      content: "Vision observation: A blue mug sits beside a keyboard.\nEntities: blue mug (object; confidence 0.91)\nActions: sitting beside keyboard (inferred)",
    });
    expect(visionLine).toContain("[Private ambient visual memory]");
    expect(visionLine).toContain("A blue mug sits beside a keyboard.");
    expect(visionLine).toContain("blue mug");
    expect(visionLine).toContain("sitting beside keyboard");
    expect(visionLine).toContain("react in character rather than reciting or diagnosing it");

    expect(formatVisualMemoryForPrompt({
      sourceType: "",
      memoryType: "note",
      content: "A plain garden memory.",
    })).toBe(null);
  });

  it("maps legacy companion names to the current user name in prompt output", async () => {
    const { buildPersonaPromptPackage } = await import("../services/llmService.js");

    const promptPackage = buildPersonaPromptPackage(
      {
        name: "Rick Sanchez",
        description: "A cynical scientist who occasionally softens around Morty.",
        traits: ["world-weary", "protective of Morty"],
        behaviorRules: ["Keep Morty focused during dangerous situations."],
        quirks: ["calls Morty out when he's panicking"],
        speechStyle: "blunt, sarcastic, and paternal toward Morty",
        notablePhrases: ["Listen, Morty"],
        values: ["Morty's safety"],
        goals: ["Get Morty home alive"],
        mood: "primarily cynical, occasionally concerned for Morty",
        responseFocusProfile: {
          defaultLens: "balanced",
          lenses: [],
        },
      },
      [],
      "",
      {
        userName: "Alex",
        conversationKey: "name-swap-test",
      },
    );

    expect(promptPackage.prompt).toContain("Alex");
    expect(promptPackage.prompt).not.toContain("around Morty");
    expect(promptPackage.prompt).not.toContain("Listen, Morty");
    expect(promptPackage.prompt).toContain("== USER ANCHOR ==");
  });
});