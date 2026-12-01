import { resolveVisionCapability } from "./visionCapabilityResolver.js";

const VISION_IMAGE_PART_TYPE = "image_url";

function hasImagePart(content) {
  if (!Array.isArray(content)) return false;
  return content.some((part) => part && typeof part === "object" && part.type === VISION_IMAGE_PART_TYPE);
}

export function hasVisionInput(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((message) => message && typeof message === "object" && hasImagePart(message.content));
}

export function getVisionSupport(config = {}) {
  return resolveVisionCapability(config).capability;
}

function formatModelLabel(capability) {
  return `${capability.provider || "unknown provider"}/${capability.modelId || "unknown model"}`;
}

export function getVisionCapabilityStatus(config = {}) {
  const capability = resolveVisionCapability(config);

  return {
    provider: capability.provider,
    baseUrl: String(config.baseUrl || "").trim(),
    model: capability.modelId || String(config.model || "").trim(),
    visionSupport: capability.capability,
    verificationSource: capability.verificationSource,
    verificationConfidence: capability.confidence,
    lastVerifiedAt: capability.verifiedAt,
    ...(capability.sourceUrl ? { sourceUrl: capability.sourceUrl } : {}),
    ...(capability.hint ? { hint: capability.hint } : {}),
  };
}

export function assertVisionCompatibility(config = {}, messages = []) {
  if (!hasVisionInput(messages)) {
    return { ok: true, support: "not_required" };
  }

  const capability = resolveVisionCapability(config);
  const support = capability.capability;
  if (support === "supported") {
    return { ok: true, support, capability };
  }

  const label = formatModelLabel(capability);
  const reason = support === "unsupported"
    ? `The selected model (${label}) is verified not to accept image inputs.`
    : `Vision compatibility for the selected model (${label}) is not verified, so Voxis will not send image inputs to it. Refresh the selected provider's model catalog or choose a model with verified image support.`;

  const error = new Error(
    `${reason} No images were sent. Remove the attached images or select a vision-capable model for this provider in Settings → Chat Provider.`,
  );
  error.statusCode = 400;
  error.code = "VISION_UNSUPPORTED";
  error.isVisionUnsupported = true;
  error.visionSupport = support;
  throw error;
}
