const VISION_IMAGE_PART_TYPE = "image_url";

function normalizeProvider(provider = "", baseUrl = "") {
  const id = String(provider || "").trim().toLowerCase();
  if (id) return id;

  const url = String(baseUrl || "").trim().toLowerCase();
  if (url.includes("openrouter.ai")) return "openrouter";
  if (url.includes("api.openai.com")) return "openai";
  if (url.includes("generativelanguage.googleapis.com") || url.includes("googleapis.com")) return "google";
  if (url.includes("api.anthropic.com")) return "anthropic";
  if (url.includes("api.groq.com")) return "groq";
  if (url.includes(":11434") || url.includes("ollama")) return "ollama";
  return "";
}

function normalizeModel(model = "") {
  return String(model || "").trim().toLowerCase();
}

function hasImagePart(content) {
  if (!Array.isArray(content)) return false;
  return content.some((part) => part && typeof part === "object" && part.type === VISION_IMAGE_PART_TYPE);
}

export function hasVisionInput(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((message) => message && typeof message === "object" && hasImagePart(message.content));
}

function matchesAny(model, patterns) {
  return patterns.some((pattern) => pattern.test(model));
}

const OPENAI_VISION_PATTERNS = [
  /(^|[/:_-])gpt-4o([/:._-]|$)/,
  /(^|[/:_-])gpt-4\.1([/:._-]|$)/,
  /(^|[/:_-])gpt-4-turbo([/:._-]|$)/,
  /(^|[/:_-])gpt-4-vision([/:._-]|$)/,
  /(^|[/:_-])chatgpt-4o([/:._-]|$)/,
];

const OPENAI_TEXT_ONLY_PATTERNS = [
  /(^|[/:_-])gpt-3\.5([/:._-]|$)/,
  /(^|[/:_-])gpt-4-0613([/:._-]|$)/,
  /(^|[/:_-])gpt-4-0314([/:._-]|$)/,
  /(^|[/:_-])gpt-4([/:._-]|$)/, // plain gpt-4 base after more specific vision patterns above
];

const ANTHROPIC_VISION_PATTERNS = [
  /(^|[/:_-])claude-3([/:._-]|$)/,
  /(^|[/:_-])claude-sonnet-4([/:._-]|$)/,
  /(^|[/:_-])claude-opus-4([/:._-]|$)/,
  /(^|[/:_-])claude-haiku-4([/:._-]|$)/,
];

const GOOGLE_VISION_PATTERNS = [
  /(^|[/:_-])gemini([/:._-]|$)/,
];

const GOOGLE_UNSUPPORTED_PATTERNS = [
  /(^|[/:_-])gemma([/:._-]|$)/,
];

const OLLAMA_VISION_PATTERNS = [
  /(^|[/:_-])llava([/:._-]|$)/,
  /(^|[/:_-])bakllava([/:._-]|$)/,
  /(^|[/:_-])moondream([/:._-]|$)/,
  /(^|[/:_-])llama3\.2-vision([/:._-]|$)/,
  /(^|[/:_-])llama4([/:._-]|$)/,
  /(^|[/:_-])minicpm-v([/:._-]|$)/,
];

const OPENROUTER_VISION_PATTERNS = [
  /openai\/gpt-4o/,
  /openai\/gpt-4\.1/,
  /openai\/gpt-4-turbo/,
  /openai\/chatgpt-4o/,
  /anthropic\/claude-3/,
  /anthropic\/claude-sonnet-4/,
  /anthropic\/claude-opus-4/,
  /anthropic\/claude-haiku-4/,
  /google\/gemini/,
  /meta-llama\/llama-3\.2-.*vision/,
  /meta-llama\/llama-4/,
];

const OPENROUTER_UNSUPPORTED_PATTERNS = [
  /google\/gemma/,
  /meta-llama\/llama-3\.3-.*instruct/, // common text-only default family
];

export function getVisionSupport(config = {}) {
  const provider = normalizeProvider(config.provider, config.baseUrl);
  const model = normalizeModel(config.model);

  if (!model) {
    return "unknown";
  }

  if (provider === "google") {
    if (matchesAny(model, GOOGLE_UNSUPPORTED_PATTERNS)) return "unsupported";
    if (matchesAny(model, GOOGLE_VISION_PATTERNS)) return "supported";
    return "unknown";
  }

  if (provider === "openai") {
    if (matchesAny(model, OPENAI_VISION_PATTERNS)) return "supported";
    if (matchesAny(model, OPENAI_TEXT_ONLY_PATTERNS)) return "unsupported";
    return "unknown";
  }

  if (provider === "anthropic") {
    if (matchesAny(model, ANTHROPIC_VISION_PATTERNS)) return "supported";
    return "unknown";
  }

  if (provider === "openrouter") {
    if (matchesAny(model, OPENROUTER_UNSUPPORTED_PATTERNS)) return "unsupported";
    if (matchesAny(model, OPENROUTER_VISION_PATTERNS)) return "supported";
    return "unknown";
  }

  if (provider === "ollama") {
    if (matchesAny(model, OLLAMA_VISION_PATTERNS)) return "supported";
    return "unknown";
  }

  if (provider === "groq") {
    return "unknown";
  }

  // Custom/unknown providers: conservative.
  return "unknown";
}

function formatModelLabel(config = {}) {
  const provider = normalizeProvider(config.provider, config.baseUrl) || "unknown provider";
  const model = normalizeModel(config.model) || "unknown model";
  return `${provider}/${model}`;
}

export function assertVisionCompatibility(config = {}, messages = []) {
  if (!hasVisionInput(messages)) {
    return { ok: true, support: "not_required" };
  }

  const support = getVisionSupport(config);
  if (support === "supported") {
    return { ok: true, support };
  }

  const label = formatModelLabel(config);
  const reason = support === "unsupported"
    ? `The selected model (${label}) is text-only and cannot process image inputs.`
    : `Vision compatibility for the selected model (${label}) is unknown, so Voxis will not send image inputs to it.`;

  const error = new Error(
    `${reason} No images were sent. Remove the attached images or select a vision-capable model for this provider in Settings → Chat Provider.`,
  );
  error.statusCode = 400;
  error.code = "VISION_UNSUPPORTED";
  error.isVisionUnsupported = true;
  error.visionSupport = support;
  throw error;
}
