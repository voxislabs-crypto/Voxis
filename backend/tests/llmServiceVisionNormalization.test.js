import { describe, expect, it } from "vitest";

import { normalizeMessagesForProvider } from "../services/llmService.js";

const gemmaConfig = {
  provider: "google",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  model: "gemma-3-27b-it",
};

function buildVisionMessages() {
  const historicalUser = { role: "user", content: "An earlier text-only question." };
  const historicalAssistant = { role: "assistant", content: "An earlier answer." };
  const currentVisionContent = [
    { type: "text", text: "What is in this image?" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
  ];
  const currentVisionMessage = { role: "user", content: currentVisionContent };

  return {
    messages: [
      { role: "system", content: "Persona instructions." },
      { role: "system", content: "Describe only visible evidence and state uncertainty." },
      historicalUser,
      historicalAssistant,
      currentVisionMessage,
    ],
    historicalUser,
    historicalAssistant,
    currentVisionMessage,
    currentVisionContent,
  };
}

describe("normalizeMessagesForProvider vision handling", () => {
  it("preserves multimodal content and injects instructions into the current vision message", () => {
    const {
      messages,
      historicalUser,
      currentVisionMessage,
      currentVisionContent,
    } = buildVisionMessages();

    const normalized = normalizeMessagesForProvider(messages, gemmaConfig);

    expect(normalized).toHaveLength(3);
    expect(normalized[0]).toBe(historicalUser);
    expect(normalized[1]).toEqual({ role: "assistant", content: "An earlier answer." });
    expect(normalized[2]).not.toBe(currentVisionMessage);

    const currentContent = normalized[2].content;
    expect(Array.isArray(currentContent)).toBe(true);
    expect(currentContent).toHaveLength(4);
    expect(currentContent[0].type).toBe("text");
    expect(currentContent[0].text).toContain("Persona instructions.");
    expect(currentContent[0].text).toContain("Describe only visible evidence and state uncertainty.");
    expect(currentContent[0].text).toContain("Follow these conversation instructions exactly before answering:");
    expect(currentContent.slice(1)).toEqual(currentVisionContent);
    expect(currentContent[2].image_url.url).toBe("data:image/jpeg;base64,AAAA");
    expect(currentContent[3].image_url.url).toBe("data:image/jpeg;base64,BBBB");
    expect(JSON.stringify(normalized)).not.toContain("[object Object]");
  });

  it("does not modify the historical user message or the original messages", () => {
    const {
      messages,
      historicalUser,
      currentVisionContent,
    } = buildVisionMessages();

    normalizeMessagesForProvider(messages, gemmaConfig);

    expect(historicalUser.content).toBe("An earlier text-only question.");
    expect(messages).toHaveLength(5);
    expect(messages[0]).toEqual({ role: "system", content: "Persona instructions." });
    expect(currentVisionContent).toHaveLength(3);
    expect(currentVisionContent[0]).toEqual({ type: "text", text: "What is in this image?" });
  });

  it("keeps text-only Gemma instruction behavior unchanged", () => {
    const messages = [
      { role: "system", content: "Persona instructions." },
      { role: "user", content: "Hello there." },
    ];

    const normalized = normalizeMessagesForProvider(messages, gemmaConfig);

    expect(normalized).toHaveLength(1);
    expect(normalized[0].role).toBe("user");
    expect(typeof normalized[0].content).toBe("string");
    expect(normalized[0].content).toContain("Persona instructions.");
    expect(normalized[0].content).toContain("Hello there.");
    expect(normalized[0].content).toContain("User message:");
  });

  it("returns messages unchanged for providers that do not use instruction inlining", () => {
    const { messages } = buildVisionMessages();
    const config = { provider: "openai", model: "gpt-4o-mini" };

    expect(normalizeMessagesForProvider(messages, config)).toBe(messages);
  });
});
