const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_PROVIDER_METADATA_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BUNDLED_RECORD_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const resolutionCache = new Map();

const LOCAL_VERIFIED_REGISTRY = new Map([
  ["openai:gpt-4o-mini", {
    capability: "supported",
    verificationSource: "local_verified_registry",
    confidence: "high",
    verifiedAt: "2026-12-01T00:00:00.000Z",
    sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o-mini",
  }],
  ["openai:gpt-4o", {
    capability: "supported",
    verificationSource: "local_verified_registry",
    confidence: "high",
    verifiedAt: "2026-12-01T00:00:00.000Z",
    sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o",
  }],
  ["openai:gpt-4o-mini-2024-07-18", {
    capability: "supported",
    verificationSource: "local_verified_registry",
    confidence: "high",
    verifiedAt: "2026-12-01T00:00:00.000Z",
    sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o-mini",
  }],
  ["openai:gpt-4o-2024-08-06", {
    capability: "supported",
    verificationSource: "local_verified_registry",
    confidence: "high",
    verifiedAt: "2026-12-01T00:00:00.000Z",
    sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o",
  }],
]);

const OFFICIAL_PROVIDER_CATALOG = new Map();

function addOfficialModels(provider, modelIds, sourceUrl) {
  for (const modelId of modelIds) {
    OFFICIAL_PROVIDER_CATALOG.set(`${provider}:${modelId}`, {
      capability: "supported",
      verificationSource: "official_provider_documentation",
      confidence: "high",
      verifiedAt: "2026-12-01T00:00:00.000Z",
      sourceUrl,
    });
  }
}

addOfficialModels("openai", [
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
], "https://developers.openai.com/api/docs/models");
addOfficialModels("anthropic", [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-haiku-4-5-20251001",
  "claude-opus-4-8",
  "claude-sonnet-4-6",
], "https://platform.claude.com/docs/en/build-with-claude/vision");
addOfficialModels("google", [
  "gemini-4-hydrogen",
], "https://aistudio.google.com/docs/image-understanding");
addOfficialModels("nvidia", [
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nemotron-3.5-super-vl-120b-a12b",
], "https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3_5-super-vl-120b-a12b");
addOfficialModels("ollama", [
  "gemma4",
  "gemma4:latest",
], "https://docs.ollama.com/capabilities/vision");

const VISION_NAME_HINTS = [
  /gpt-4o/,
  /gpt-4\.1/,
  /claude-(?:3|sonnet-4|opus-4|haiku-4)/,
  /gemini/,
  /llava/,
  /bakllava/,
  /moondream/,
  /llama3\.2-vision/,
  /llama4/,
  /minicpm-v/,
];

const TEXT_NAME_HINTS = [
  /gpt-3\.5/,
  /gpt-4-(?:0613|0314)/,
  /gemma/,
  /llama-3\.3-.*instruct/,
];

export function normalizeVisionProvider(provider = "", baseUrl = "") {
  const id = String(provider || "").trim().toLowerCase();
  if (id) return id;

  const url = String(baseUrl || "").trim().toLowerCase();
  if (url.includes("openrouter.ai")) return "openrouter";
  if (url.includes("api.openai.com")) return "openai";
  if (url.includes("integrate.api.nvidia.com")) return "nvidia";
  if (url.includes("generativelanguage.googleapis.com") || url.includes("googleapis.com")) return "google";
  if (url.includes("api.anthropic.com")) return "anthropic";
  if (url.includes("api.groq.com")) return "groq";
  if (url.includes(":11434") || url.includes("ollama")) return "ollama";
  if (url.includes("api.x.ai")) return "grok";
  return "";
}

function normalizeModelId(model = "") {
  return String(model || "").trim().toLowerCase();
}

function cacheEndpoint(config) {
  const raw = String(config?.baseUrl || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return raw.toLowerCase().replace(/\/+$/, "");
  }
}

function isOfficialProviderEndpoint(provider, baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) return true;

  let hostname = "";
  try {
    hostname = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }

  if (provider === "openai") return hostname === "api.openai.com";
  if (provider === "nvidia") return hostname === "integrate.api.nvidia.com";
  if (provider === "anthropic") return hostname === "api.anthropic.com";
  if (provider === "openrouter") return hostname === "openrouter.ai";
  if (provider === "google") {
    return hostname === "generativelanguage.googleapis.com"
      || hostname.endsWith(".googleapis.com");
  }
  if (provider === "groq") return hostname === "api.groq.com";
  if (provider === "grok") return hostname === "api.x.ai";
  if (provider === "ollama") return true;
  return false;
}

function findSelectedModelMetadata(config, modelId) {
  if (!Array.isArray(config?.models)) return null;
  const matchingModels = config.models.filter(
    (entry) => normalizeModelId(entry?.id) === modelId,
  );
  if (matchingModels.length !== 1) return null;
  return matchingModels[0];
}

function hasFreshProviderMetadata(metadata) {
  const verifiedAt = Date.parse(String(metadata?.capabilityVerifiedAt || ""));
  const age = Date.now() - verifiedAt;
  return Number.isFinite(verifiedAt) && age >= -5 * 60 * 1000 && age <= MAX_PROVIDER_METADATA_AGE_MS;
}

function isFreshRecord(record, maxAgeMs) {
  const verifiedAt = Date.parse(String(record?.verifiedAt || ""));
  const age = Date.now() - verifiedAt;
  return Number.isFinite(verifiedAt) && age >= -5 * 60 * 1000 && age <= maxAgeMs;
}

function readExplicitApiCapability(metadata) {
  let modalitiesCapability = null;
  if (Array.isArray(metadata?.inputModalities) && metadata.inputModalities.length > 0) {
    const modalities = metadata.inputModalities
      .filter((modality) => typeof modality === "string")
      .map((modality) => modality.trim().toLowerCase());
    const recognized = modalities.filter((modality) => (
      ["text", "image", "images", "image_url", "audio", "video", "file"].includes(modality)
    ));
    if (recognized.length) {
      modalitiesCapability = recognized.some((modality) => (
        ["image", "images", "image_url"].includes(modality)
      )) ? "supported" : "unsupported";
    }
  }

  if (typeof metadata?.supportsVision === "boolean") {
    const booleanCapability = metadata.supportsVision ? "supported" : "unsupported";
    return modalitiesCapability && modalitiesCapability !== booleanCapability
      ? null
      : booleanCapability;
  }

  return modalitiesCapability;
}

function getApiCacheKey(provider, modelId, config, metadata) {
  const modalities = Array.isArray(metadata.inputModalities)
    ? metadata.inputModalities.map((value) => String(value).toLowerCase()).sort().join(",")
    : String(metadata.supportsVision);
  return [
    provider,
    cacheEndpoint(config),
    modelId,
    modalities,
    String(metadata.capabilitySource || ""),
    String(metadata.capabilityVerifiedAt || ""),
  ].join(":");
}

function readCachedResolution(key) {
  const entry = resolutionCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    resolutionCache.delete(key);
    return null;
  }
  return entry.record;
}

function cacheResolution(key, record) {
  if (resolutionCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = resolutionCache.keys().next().value;
    if (oldestKey) resolutionCache.delete(oldestKey);
  }
  resolutionCache.set(key, {
    record,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function getNameHint(provider, modelId) {
  const value = `${provider}/${modelId}`;
  if (VISION_NAME_HINTS.some((pattern) => pattern.test(value))) return "possible_vision";
  if (TEXT_NAME_HINTS.some((pattern) => pattern.test(value))) return "possible_text_only";
  return null;
}

function makeUnknownRecord(provider, modelId) {
  const hint = getNameHint(provider, modelId);
  return {
    provider,
    modelId,
    capability: "unknown",
    verificationSource: hint ? "model_name_heuristic" : "no_verified_source",
    confidence: hint ? "low" : "none",
    verifiedAt: null,
    ...(hint ? { hint } : {}),
  };
}

function withIdentity(provider, modelId, record) {
  return {
    provider,
    modelId,
    capability: record.capability,
    verificationSource: record.verificationSource,
    confidence: record.confidence,
    verifiedAt: record.verifiedAt,
    ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {}),
  };
}

export function resolveVisionCapability(config = {}) {
  const provider = normalizeVisionProvider(config.provider, config.baseUrl);
  const modelId = normalizeModelId(config.model);
  if (!provider || !modelId) return makeUnknownRecord(provider, modelId);

  const registryKey = `${provider}:${modelId}`;
  const localRecord = LOCAL_VERIFIED_REGISTRY.get(registryKey);
  const trustedOfficialEndpoint = isOfficialProviderEndpoint(provider, config.baseUrl);
  if (
    localRecord
    && trustedOfficialEndpoint
    && isFreshRecord(localRecord, MAX_BUNDLED_RECORD_AGE_MS)
  ) {
    return withIdentity(provider, modelId, localRecord);
  }

  const metadata = findSelectedModelMetadata(config, modelId);
  const apiCapability = readExplicitApiCapability(metadata);
  const trustedApiSource = String(metadata?.capabilitySource || "").trim().toLowerCase()
    === `provider_api:${provider}`;
  if (
    metadata
    && trustedApiSource
    && trustedOfficialEndpoint
    && apiCapability
    && hasFreshProviderMetadata(metadata)
  ) {
    const cacheKey = getApiCacheKey(provider, modelId, config, metadata);
    const cached = readCachedResolution(cacheKey);
    if (cached) return cached;

    const record = withIdentity(provider, modelId, {
      capability: apiCapability,
      verificationSource: metadata.capabilitySource || "provider_api_metadata",
      confidence: metadata.capabilityConfidence || "high",
      verifiedAt: metadata.capabilityVerifiedAt,
    });
    cacheResolution(cacheKey, record);
    return record;
  }

  const officialRecord = OFFICIAL_PROVIDER_CATALOG.get(registryKey);
  if (
    officialRecord
    && trustedOfficialEndpoint
    && isFreshRecord(officialRecord, MAX_BUNDLED_RECORD_AGE_MS)
  ) {
    return withIdentity(provider, modelId, officialRecord);
  }

  return makeUnknownRecord(provider, modelId);
}

export function clearVisionCapabilityCache() {
  resolutionCache.clear();
}
