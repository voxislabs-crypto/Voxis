// All dual-regulator switches default off. Chat and the fast loop stay
// on the existing path until a flag is set in the environment.

function enabled(name) {
  const value = String(process.env[name] ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "on" || value === "yes";
}

export function isMemoryCouncilEnabled() {
  return enabled("VOXIS_MEMORY_COUNCIL");
}

export function isCognitiveCouncilEnabled() {
  return enabled("VOXIS_COGNITIVE_COUNCIL");
}

export function isMemoryCouncilApplyEnabled() {
  return enabled("VOXIS_MEMORY_COUNCIL_APPLY");
}

export function isInfluenceApplyEnabled() {
  return enabled("VOXIS_INFLUENCE_APPLY");
}

export function isMemoryLayersEnabled() {
  return enabled("VOXIS_MEMORY_LAYERS");
}

export function isInfluenceNotesEnabled() {
  return enabled("VOXIS_INFLUENCE_NOTES");
}

export function isMemoryCandidateReviewEnabled() {
  return enabled("VOXIS_EXPERIMENT_MEMORY_REVIEW");
}
