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

// One positive integer. Lists, words, zero, and leading zeros are rejected.
const PILOT_ID = /^[1-9]\d*$/;

export function parsePilotPersonalityId(value) {
  const text = String(value ?? "").trim();
  if (!PILOT_ID.test(text)) return null;
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return id;
}

export function memoryPilotPersonalityId() {
  return parsePilotPersonalityId(process.env.VOXIS_MEMORY_PILOT_PERSONALITY_ID);
}

export function influencePilotPersonalityId() {
  return parsePilotPersonalityId(process.env.VOXIS_INFLUENCE_PILOT_PERSONALITY_ID);
}

// Shadow scope chooses who may be sent to a model. It never grants apply.
export function memoryShadowPersonalityId() {
  return parsePilotPersonalityId(process.env.VOXIS_MEMORY_SHADOW_PERSONALITY_ID);
}

export function cognitiveShadowPersonalityId() {
  return parsePilotPersonalityId(process.env.VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID);
}

function authorizationFor(applyEnabled, pilotId, personalityId) {
  if (!applyEnabled) {
    return { apply: false, reason: "apply_disabled", pilotId };
  }
  if (pilotId == null) {
    return { apply: false, reason: "pilot_closed", pilotId: null };
  }
  if (Number(personalityId) !== pilotId) {
    return { apply: false, reason: "not_pilot", pilotId };
  }
  return { apply: true, reason: null, pilotId };
}

export function memoryApplyAuthorizedFor(personalityId) {
  return authorizationFor(
    isMemoryCouncilApplyEnabled(),
    memoryPilotPersonalityId(),
    personalityId,
  );
}

export function influenceApplyAuthorizedFor(personalityId) {
  return authorizationFor(
    isInfluenceApplyEnabled(),
    influencePilotPersonalityId(),
    personalityId,
  );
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
