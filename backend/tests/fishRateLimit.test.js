/**
 * Fish Gateway rate limiting (regression).
 *
 * The Gateway allows 5 speech requests per minute per model. The sixth request
 * inside that window answers 429 with a rate-limit body. Voxis must surface it
 * as a classified, terminal provider error and never as audio. These tests
 * inject fetch, so they make no network call and touch no database.
 */
import { describe, expect, it, vi } from "vitest";
import { synthesizeFishSpeech } from "../services/fishAudioAdapter.js";

const TEST_KEY = "gateway-test-key-not-real";
const RATE_LIMIT_BODY = JSON.stringify({
  error: {
    message:
      "Rate limit exceeded for fish-audio/s3-pro on fish-audio: limit of 5 requests per minute reached.",
  },
});

function responseDouble({ status, body }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  };
}

function rateLimitedFetch() {
  return vi.fn(async () => responseDouble({ status: 429, body: RATE_LIMIT_BODY }));
}

async function captureError(fetchImpl) {
  return synthesizeFishSpeech({
    text: "One short line.",
    apiKey: TEST_KEY,
    referenceId: "6670c7558bc44ccaba594624c429ff70",
    model: "fish-audio/s3-pro",
    fetchImpl,
  }).then(
    () => null,
    (caught) => caught,
  );
}

describe("synthesizeFishSpeech rate limiting", () => {
  it("classifies a 429 as a rate_limited fish error", async () => {
    const fetchImpl = rateLimitedFetch();

    await expect(synthesizeFishSpeech({
      text: "One short line.",
      apiKey: TEST_KEY,
      referenceId: "6670c7558bc44ccaba594624c429ff70",
      model: "fish-audio/s3-pro",
      fetchImpl,
    })).rejects.toMatchObject({
      statusCode: 429,
      ttsProvider: "fish",
      ttsProviderCode: "rate_limited",
      providerStatus: 429,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps the Gateway quota text out of retry and abort classes", async () => {
    const error = await captureError(rateLimitedFetch());

    expect(error).toBeTruthy();
    expect(error.message).toContain("AI Gateway rate limit reached");
    expect(error.message).toContain("5 requests per minute");
    expect(error.ttsProviderCode).not.toBe("timeout");
    expect(error.ttsProviderCode).not.toBe("aborted");
    expect(error).not.toHaveProperty("buffer");
  });

  it("redacts the gateway key from the error message", async () => {
    const error = await captureError(rateLimitedFetch());

    expect(error).toBeTruthy();
    expect(error.message).not.toContain(TEST_KEY);
  });
});
