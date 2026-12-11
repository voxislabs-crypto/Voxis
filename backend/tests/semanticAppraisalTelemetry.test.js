import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const mocks = vi.hoisted(() => ({
  getLlmRuntimeConfig: vi.fn(),
  setLlmRuntimeConfig: vi.fn(),
  getSavedLlmCredentials: vi.fn(() => []),
  fetchProviderModels: vi.fn(),
}));

vi.mock("../models/settingsModel.js", () => ({
  getLlmRuntimeConfig: mocks.getLlmRuntimeConfig,
  setLlmRuntimeConfig: mocks.setLlmRuntimeConfig,
  getSavedLlmCredentials: mocks.getSavedLlmCredentials,
  getProfaneFilterConfig: vi.fn(() => ({ enabled: false })),
}));

vi.mock("../models/memoryModel.js", () => ({
  getPersonalityMemoryByType: vi.fn(() => []),
}));

vi.mock("../services/providerDiscoveryService.js", () => ({
  fetchProviderModels: mocks.fetchProviderModels,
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

import { adjudicateMoodShift } from "../services/llmService.js";
import { createTurnPerformanceTracker } from "../services/turnPerformance.js";

const APPRAISAL = {
  valenceImpact: 0.12,
  arousalImpact: 0.08,
  dominanceImpact: 0.05,
  confidence: 0.91,
  rationale: "The supplied turn contains explicit reassurance.",
  appraisal: {
    cue: "identity reassurance",
    personaRead: "The user distinguishes expression from identity.",
    emotionFamily: "engaged collaboration",
    continuity: "new",
  },
};

function successResponse(payload = APPRAISAL, usage = { prompt_tokens: 321, completion_tokens: 87 }) {
  return {
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue({
      model: "provider-returned-model",
      choices: [{ message: { content: JSON.stringify(payload) } }],
      usage,
    }),
  };
}

function errorResponse(status, message) {
  return {
    ok: false,
    status,
    text: vi.fn().mockResolvedValue(JSON.stringify({ error: { message } })),
  };
}

function configuredRuntime(overrides = {}) {
  mocks.getLlmRuntimeConfig.mockReturnValue({
    provider: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "test-api-key",
    model: "primary-model",
    models: [
      { id: "primary-model", isFree: true },
      { id: "fallback-model", isFree: true },
    ],
    ...overrides,
  });
}

function appraisalRequest(overrides = {}) {
  return {
    personality: { name: "Telemetry Test Persona", creativeContext: "default" },
    message: "I want to preserve your identity while changing expression.",
    recentMessages: [],
    baseline: { valence: 0, arousal: 0, dominance: 0 },
    currentMood: { valence: -0.2, arousal: 0.3, dominance: -0.1 },
    ruleBasedImpact: { valenceImpact: -0.1, arousalImpact: 0.2, dominanceImpact: -0.2 },
    ...overrides,
  };
}

describe("semantic appraisal provider telemetry", () => {
  beforeEach(() => {
    mocks.getLlmRuntimeConfig.mockReset();
    mocks.setLlmRuntimeConfig.mockReset();
    mocks.getSavedLlmCredentials.mockReset();
    mocks.getSavedLlmCredentials.mockReturnValue([]);
    mocks.fetchProviderModels.mockReset();
    mocks.fetchProviderModels.mockResolvedValue({ models: [] });
    vi.stubGlobal("fetch", vi.fn());
    process.env.MOOD_ADJUDICATION_ENABLED = "true";
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;
    delete process.env.LLM_LOCK_ENV;
    delete process.env.OPENROUTER_AUTO_FALLBACK_EARLY;
    configuredRuntime();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.MOOD_ADJUDICATION_ENABLED;
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;
    delete process.env.LLM_LOCK_ENV;
    delete process.env.OPENROUTER_AUTO_FALLBACK_EARLY;
  });

  it("captures provider, model, duration, and token usage without recording appraisal content", async () => {
    global.fetch.mockResolvedValue(successResponse());
    const tracker = createTurnPerformanceTracker({
      turnId: "semantic-telemetry-private-turn",
      channel: "text",
      personaId: 24,
    });

    const result = await adjudicateMoodShift({
      ...appraisalRequest(),
      turnPerformance: tracker,
    });

    expect(result).toMatchObject({ confidence: 0.91, appraisal: { cue: "identity reassurance" } });
    expect(tracker.snapshot().providerAttempts).toHaveLength(1);
    expect(tracker.snapshot().providerAttempts[0]).toMatchObject({
      attempt: 1,
      provider: "openrouter",
      model: "primary-model",
      responseModel: "provider-returned-model",
      inputTokens: 321,
      outputTokens: 87,
      outcome: "success",
      fallback: false,
      requestToHeadersMs: expect.any(Number),
      totalMs: expect.any(Number),
    });

    const serialized = JSON.stringify(tracker.snapshot());
    expect(serialized).not.toContain("preserve your identity");
    expect(serialized).not.toContain("identity reassurance");
    expect(serialized).not.toContain("The user distinguishes");
    expect(serialized).not.toContain("semantic-telemetry-private-turn");
  });

  it("includes controlled provider wait time in the measured attempt duration", async () => {
    global.fetch.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return successResponse();
    });
    const tracker = createTurnPerformanceTracker({ turnId: "delayed-provider-turn", channel: "text" });

    await adjudicateMoodShift({
      ...appraisalRequest(),
      turnPerformance: tracker,
    });

    const attempt = tracker.snapshot().providerAttempts[0];
    expect(attempt.requestToHeadersMs).toBeGreaterThanOrEqual(15);
    expect(attempt.totalMs).toBeGreaterThanOrEqual(15);
  });

  it("records primary failure and successful billing fallback as separate attempts", async () => {
    mocks.getLlmRuntimeConfig.mockReturnValue({
      provider: "grok",
      baseUrl: "https://api.x.ai/v1",
      apiKey: "primary-key",
      model: "grok-primary",
      models: [{ id: "grok-primary", isFree: false }],
    });
    mocks.getSavedLlmCredentials.mockReturnValue([{
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "fallback-key",
    }]);
    global.fetch
      .mockResolvedValueOnce(errorResponse(402, "Payment required: out of credits"))
      .mockResolvedValueOnce(successResponse());

    const tracker = createTurnPerformanceTracker({ turnId: "fallback-turn", channel: "voice" });
    const result = await adjudicateMoodShift({
      ...appraisalRequest(),
      turnPerformance: tracker,
    });

    expect(result?.confidence).toBe(0.91);
    expect(tracker.snapshot().providerAttempts).toHaveLength(2);
    expect(tracker.snapshot().providerAttempts[0]).toMatchObject({
      attempt: 1,
      provider: "grok",
      model: "grok-primary",
      outcome: "failure",
      fallback: false,
      providerStatus: 402,
    });
    expect(tracker.snapshot().providerAttempts[1]).toMatchObject({
      attempt: 2,
      provider: "openai",
      model: "gpt-4o-mini",
      outcome: "success",
      fallback: true,
      fallbackReason: "billing_block",
      inputTokens: 321,
      outputTokens: 87,
    });
  });

  it("records terminal provider failures and leaves unavailable token usage null", async () => {
    global.fetch.mockResolvedValue(errorResponse(500, "synthetic provider failure"));
    const tracker = createTurnPerformanceTracker({ turnId: "failed-turn", channel: "text" });

    const result = await adjudicateMoodShift({
      ...appraisalRequest(),
      turnPerformance: tracker,
    });

    expect(result).toBeNull();
    expect(tracker.snapshot().providerAttempts).toHaveLength(1);
    expect(tracker.snapshot().providerAttempts[0]).toMatchObject({
      provider: "openrouter",
      model: "primary-model",
      outcome: "failure",
      providerStatus: 500,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it("records an aborted provider attempt as cancelled rather than silently dropping it", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("Synthetic cancellation", "AbortError"));
    global.fetch.mockRejectedValue(new DOMException("Synthetic cancellation", "AbortError"));
    const tracker = createTurnPerformanceTracker({ turnId: "cancelled-turn", channel: "voice" });

    const result = await adjudicateMoodShift({
      ...appraisalRequest(),
      signal: controller.signal,
      turnPerformance: tracker,
    });

    expect(result).toBeNull();
    expect(tracker.snapshot().providerAttempts).toHaveLength(1);
    expect(tracker.snapshot().providerAttempts[0]).toMatchObject({
      provider: "openrouter",
      model: "primary-model",
      outcome: "cancelled",
      errorClass: "AbortError",
      requestToHeadersMs: null,
      inputTokens: null,
      outputTokens: null,
    });
  });
});

describe("text controller semantic-appraisal telemetry wiring", () => {
  it("forwards the turn tracker through both regular and safety mood-step paths", () => {
    const source = readFileSync(new URL("../controllers/chatController.js", import.meta.url), "utf8");
    const moodStepCalls = [...source.matchAll(/stepAndPersistTurnMood\(\{([\s\S]*?)\n\s*\}\)/g)];

    expect(moodStepCalls).toHaveLength(2);
    for (const [, options] of moodStepCalls) {
      expect(options).toContain("turnPerformance");
    }
  });
});
