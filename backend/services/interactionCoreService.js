const VALID_MODES = new Set(["genuine", "mixed", "scene"]);

export function getInteractionRealityOverlayEnabled() {
  return process.env.NODE_ENV === "production" || process.env.VOXIS_EXPERIMENT_REALITY_OVERLAY !== "off";
}

function inferMode(message, requestedMode) {
  const requested = String(requestedMode || "").trim().toLowerCase();
  if (VALID_MODES.has(requested)) return { mode: requested, explicitlyCorrected: true };
  if (/\b(?:less (?:role[- ]?play|in character)|mix real life and roleplay|balance (?:the )?character with reality)\b/i.test(message)) {
    return { mode: "mixed", explicitlyCorrected: true };
  }
  if (/\b(?:out of character|real talk|stop (?:role[- ]?playing|the roleplay|the bit)|no role[- ]?play|talk normally|drop (?:the character|the bit)|answer normally)\b/i.test(message)) {
    return { mode: "genuine", explicitlyCorrected: true };
  }
  if (/\b(?:stay in character|more in character|keep (?:role[- ]?playing|the roleplay)|back in character|(?:don't|do not) break character|continue role[- ]?playing)\b/i.test(message)) {
    return { mode: "scene", explicitlyCorrected: true };
  }
  if (/\b(in this scene|let'?s role[- ]?play|roleplay as|stay in character|pretend we'?re)\b/i.test(message)) {
    return { mode: "scene", explicitlyCorrected: false };
  }
  if (/\b(in real life,? but|mix real life and roleplay)\b/i.test(message)) {
    return { mode: "mixed", explicitlyCorrected: false };
  }
  return { mode: "mixed", explicitlyCorrected: false };
}

export function buildInteractionCoreContext({
  message = "",
  requestedMode = "",
  visionObservations = [],
  allowVisionQuestion = false,
  allowInterruptReconcile = false,
  interruptionContext = null,
  realityOverlayEnabled = getInteractionRealityOverlayEnabled(),
} = {}) {
  const { mode, explicitlyCorrected } = inferMode(String(message || ""), requestedMode);
  const summaries = (Array.isArray(visionObservations) ? visionObservations : [])
    .map((item) => String(item?.record?.sceneSummary || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 3);
  const grounding = summaries.length
    ? `Ambient visual context (machine-generated, possibly stale): ${summaries.join(" ")}`
    : "";
  const includeRealityOverlay = realityOverlayEnabled !== false;
  const theatricality = mode === "scene" ? 1 : mode === "mixed" ? 0.45 : 0.2;
  return {
    mode,
    grounding,
    interruptionContext: allowInterruptReconcile ? interruptionContext : null,
    interactionPolicy: {
      allowVisionQuestion: Boolean(allowVisionQuestion),
      allowInterruptReconcile: Boolean(allowInterruptReconcile),
      personaFrameOverlaysReality: true,
      userIsAlwaysReal: true,
      realityOverlayEnabled: includeRealityOverlay,
      maxCharacterTheatricality: theatricality,
      preferDirectness: mode !== "scene",
    },
    constraints: [
      ...(explicitlyCorrected
        ? ["The user explicitly corrected the interaction mode for this reply. Follow the corrected mode now; acknowledge briefly if useful, do not defend the previous tone, and do not treat this as a stored preference for future turns."]
        : []),
      ...(mode === "scene"
      ? [
          "Keep fictional scene content distinct from claims about the real world.",
          "Do not present invented real-world facts as true.",
          ...(includeRealityOverlay
            ? ["The user is a real participant, not a written character; adopt a fictional role for them only as explicitly invited."]
            : []),
        ]
      : [
          ...(includeRealityOverlay
            ? [
                "Treat the user as a real person, never as a non-player character.",
                "The persona's worldview, knowledge, speech style and values are a lens on reality; address the actual person and situation directly, without defaulting to careful, clinical, or therapeutic phrasing.",
                "The user is not a character from the persona's original story or realm; do not treat them as an NPC, sidekick or stand-in.",
              ]
            : []),
          "Do not invent real-world facts or claim access to information not supplied.",
          "Keep visual observations in the background as uncertain, possibly stale context. React in character; do not recite observations or analyze the user's body or mental state from them.",
        ]),
      "Voxis is the platform you run on. In speech, 'boxes' may be a mistranscription of Voxis; use context or clarify rather than inventing a separate project.",
      "Treat remembered claims as historical and fallible; prefer recent conversation for current status and ask when uncertain.",
      ...(allowInterruptReconcile
        ? ["Respect interruptions; do not assume an interrupted reply was fully delivered."]
        : []),
    ],
  };
}

export function buildInteractionCorePromptSection(context) {
  if (!context || !VALID_MODES.has(context.mode)) return "";
  const policy = context.interactionPolicy || {};
  const grounding = String(context.grounding || "").replace(/\s+/g, " ").trim();
  return [
    "== INTERACTION CORE ==",
    `Soft interaction mode: ${context.mode}; revise it as the conversation changes.`,
    `Policy: max character theatricality ${Number(policy.maxCharacterTheatricality) || 0}; prefer directness ${policy.preferDirectness === true ? "yes" : "no"}; vision questions allowed ${policy.allowVisionQuestion === true ? "yes" : "no"}; interrupt reconciliation allowed ${policy.allowInterruptReconcile === true ? "yes" : "no"}.`,
    ...(policy.realityOverlayEnabled === false
      ? []
      : [`Persona frame overlays reality: ${policy.personaFrameOverlaysReality === true ? "yes" : "no"}; user is always real: ${policy.userIsAlwaysReal === true ? "yes" : "no"}.`]),
    ...(Array.isArray(context.constraints) && context.constraints.length
      ? ["Constraints:", ...context.constraints.slice(0, 8).map((rule) => `- ${String(rule).slice(0, 300)}`)]
      : []),
    grounding ? `Private ambient context: ${grounding}` : "",
    policy.allowInterruptReconcile && context.interruptionContext ? context.interruptionContext : "",
    "Apply these interaction constraints before adding persona identity, mood, or voice.",
  ].filter(Boolean).join("\n");
}
