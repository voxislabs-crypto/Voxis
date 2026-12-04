import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  synthesize: vi.fn(),
}));

vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: () => ({ localUserId: 7 }),
  resolveOwnedPersona: () => ({ id: 7, voiceProfile: { engine: "fish" } }),
}));

vi.mock("../services/ttsService.js", () => ({
  chatUsesSopro: () => false,
  generateSpeechAudio: mocks.synthesize,
  personaHasOpenVoiceReference: () => false,
  getTtsHealthStatus: async () => ({ routing: {}, engines: {} }),
  isTtsConfigured: () => true,
  listPiperVoiceOptions: vi.fn(),
  listKokoroVoices: vi.fn(),
  listProviderStatus: vi.fn(),
  listProviderOptions: vi.fn(),
}));

vi.mock("../services/voiceProfileSanitizer.js", () => ({
  sanitizeVoiceProfile: (requested, saved) => requested || saved,
}));

const { generateSpeechHandler } = await import("../controllers/ttsController.js");

describe("Gateway Fish chat speech", () => {
  beforeEach(() => {
    vi.stubEnv("FISH_TTS_BATCH", "true");
    vi.stubEnv("TTS_ENGINE", "auto");
    mocks.synthesize.mockReset();
    mocks.synthesize.mockResolvedValue({
      buffer: Buffer.from("audio"), contentType: "audio/wav", engine: "fish",
      sfx: [{ tag: "laugh", progress: 0.5 }],
    });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("generates one full clip for a long multi-paragraph chat reply", async () => {
    const text = `${"First sentence. ".repeat(50)}\n\nFinal paragraph.`;
    const res = {
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      send: vi.fn(),
    };
    const next = vi.fn();
    await generateSpeechHandler({
      params: { id: "7" },
      body: { text, chatReply: true, voiceProfile: { engine: "fish" } },
    }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(mocks.synthesize).toHaveBeenCalledTimes(1);
    expect(mocks.synthesize).toHaveBeenCalledWith(expect.objectContaining({ text, surface: "chat" }));
    expect(res.headers["Content-Type"]).toBe("audio/wav");
    expect(JSON.parse(decodeURIComponent(res.headers["X-Voxis-Tts-Sfx-Timeline"])))
      .toEqual([{ tag: "laugh", progress: 0.5 }]);
    expect(res.send).toHaveBeenCalledWith(Buffer.from("audio"));
  });

  it("streams a long chat reply as two balanced Fish requests when batching is disabled", async () => {
    vi.stubEnv("FISH_TTS_BATCH", "false");
    const text = "A complete sentence about one subject. ".repeat(30);
    const res = {
      headers: {},
      lines: [],
      setHeader(name, value) { this.headers[name] = value; },
      flushHeaders: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      write(line) { this.lines.push(JSON.parse(line)); return true; },
      end: vi.fn(),
    };
    const next = vi.fn();

    await generateSpeechHandler({
      params: { id: "7" },
      body: { text, chatReply: true, voiceProfile: { engine: "fish" } },
    }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mocks.synthesize).toHaveBeenCalledTimes(2);
    expect(mocks.synthesize.mock.calls.map(([options]) => options.text).join(" ")).toBe(text.trim());
    expect(res.headers["Content-Type"]).toContain("application/x-ndjson");
    expect(res.lines.filter((line) => line.event === "sentence")).toHaveLength(2);
    expect(res.lines.at(-1)).toMatchObject({ event: "done", sentenceCount: 2 });
  });

  it("returns provider errors instead of claiming a complete reply", async () => {
    const error = Object.assign(new Error("Rate limited"), {
      ttsProvider: "fish", ttsProviderCode: "rate_limited", statusCode: 429, providerStatus: 429,
    });
    mocks.synthesize.mockRejectedValue(error);
    const res = {
      status: vi.fn(function status(code) { this.statusCode = code; return this; }),
      json: vi.fn(),
    };
    await generateSpeechHandler({
      params: { id: "7" },
      body: { text: "First paragraph.\n\nSecond paragraph.", chatReply: true, voiceProfile: { engine: "fish" } },
    }, res, vi.fn());
    expect(mocks.synthesize).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(429);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Rate limited" }));
  });
});
