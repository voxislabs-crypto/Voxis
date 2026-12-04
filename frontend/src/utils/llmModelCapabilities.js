function hasImageModality(model) {
  const modalities = Array.isArray(model?.inputModalities)
    ? model.inputModalities.map((modality) => String(modality || "").trim().toLowerCase())
    : [];
  return modalities.some((modality) => ["image", "images", "image_url"].includes(modality));
}

export function getModelVisionCategory(model = {}) {
  const modalities = Array.isArray(model.inputModalities)
    ? model.inputModalities.map((modality) => String(modality || "").trim().toLowerCase()).filter(Boolean)
    : [];
  const modalitySupportsVision = hasImageModality({ inputModalities: modalities });
  const supportsVision = typeof model.supportsVision === "boolean" ? model.supportsVision : null;

  if (supportsVision !== null && modalities.length > 0 && supportsVision !== modalitySupportsVision) {
    return "unknown";
  }
  if (supportsVision === true || modalitySupportsVision) return "vision";
  if (supportsVision === false || modalities.length > 0) return "text";
  return "unknown";
}

const MODEL_VISION_GROUPS = [
  { id: "vision", label: "Vision capable" },
  { id: "text", label: "Text only" },
  { id: "unknown", label: "Vision capability unknown" },
];

export function groupModelsByVisionCapability(models = []) {
  const grouped = new Map(MODEL_VISION_GROUPS.map(({ id }) => [id, []]));
  for (const model of Array.isArray(models) ? models : []) {
    grouped.get(getModelVisionCategory(model)).push(model);
  }
  return MODEL_VISION_GROUPS
    .map((group) => ({ ...group, models: grouped.get(group.id) }))
    .filter((group) => group.models.length > 0);
}
