import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetLlmRuntimeConfig = vi.fn();
const mockSetLlmRuntimeConfig = vi.fn();
const mockGetSavedLlmCredentials = vi.fn(() => []);

vi.mock("../models/settingsModel.js", () => ({
  getLlmRuntimeConfig: mockGetLlmRuntimeConfig,
  setLlmRuntimeConfig: mockSetLlmRuntimeConfig,
  getSavedLlmCredentials: mockGetSavedLlmCredentials,
  getProfaneFilterConfig: vi.fn(() => ({ enabled: false })),
}));

vi.mock("../services/providerDiscoveryService.js", () => ({
  fetchProviderModels: vi.fn(),
}));

describe("llm tool calls", () => {
  beforeEach(() => {
    vi.resetModules();
    mockGetLlmRuntimeConfig.mockReset();
    mockSetLlmRuntimeConfig.mockReset();
    mockGetSavedLlmCredentials.mockReset();
    mockGetSavedLlmCredentials.mockReturnValue([]);
    mockGetLlmRuntimeConfig.mockReturnValue(null);
    process.env.LLM_API_KEY = "sk-test";
    process.env.LLM_BASE_URL = "https://api.groq.com/openai/v1";
    process.env.LLM_MODEL = "qwen/qwen3.8-27b";
    delete process.env.LLM_LOCK_ENV;
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns tool calls without requiring message content", async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        model: "qwen/qwen3.8-27b",
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "list_folder",
                    arguments: "{\"path\":\"X:\\\\Voxis\"}",
                  },
                },
              ],
            },
          },
        ],
      }),
    });

    const { generateChatCompletionWithTools } = await import("../services/llmService.js");
    const result = await generateChatCompletionWithTools(
      [{ role: "user", content: "list X:\\Voxis" }],
      { tools: [{ type: "function", function: { name: "list_folder" } }] },
    );

    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.tools).toHaveLength(1);
    expect(body.tool_choice).toBe("auto");
    expect(result.toolCalls[0].function.name).toBe("list_folder");
    expect(result.reply).toBe("");
  });

  it("marks a provider that rejects tools", async () => {
    const { isToolsUnsupportedError } = await import("../services/llmService.js");
    const error = new Error("LLM request failed with 400: tools are unsupported for this model");
    error.providerStatus = 400;
    expect(isToolsUnsupportedError(error)).toBe(true);
    expect(isToolsUnsupportedError(new Error("network down"))).toBe(false);
  });
});
