import { interpretEmotionSpectrum } from "./emotionSpectrum.js";

const ONTOLOGICAL_PATTERNS = [
  /\b(?:conscious(?:ness)?|sentien(?:t|ce)|subjective experience|qualia)\b/i,
  /\b(?:actually|literally|really|genuinely)\s+(?:feel|experience)\b.{0,50}\b(?:emotions?|feelings?|happiness|happy|sad|anger|joy|pain)\b/i,
  /\b(?:feel|experience)\b.{0,40}\b(?:as an ai|as a machine|subjectively|for real|literally)\b/i,
  /\b(?:just|only)\s+(?:simulat(?:e|ing)|pretend(?:ing)?|generat(?:e|ing))\b.{0,50}\b(?:emotions?|feelings?|happy|sad|anger|joy)\b/i,
  /\b(?:are|r)\s+you\s+(?:an?\s+)?(?:ai|artificial intelligence|language model|bot|machine|software|human|person)\b/i,
  /\b(?:are|r)\s+you\s+(?:really|actually)\s+(?:real|human|a person)\b/i,
  /\bwhat\s+are\s+you\s+(?:really|actually)\b/i,
];

const ORDINARY_EMOTION_PATTERNS = [
  /\b(?:are|do)\s+you\s+(?:feel|feeling|seem|sound)\s+(?:happy|sad|angry|annoyed|excited|curious|proud|upset|okay|good|bad|lonely|worried)\b/i,
  /\bhow\s+are\s+you\s+feeling\b/i,
  /\bwhat\s+are\s+you\s+feeling\b/i,
  /\bdo\s+you\s+(?:like|enjoy|love|hate|miss|prefer)\b/i,
  /\b(?:are you|you seem)\s+(?:happy|excited|irritated|curious|proud|disappointed|nervous|playful)\b/i,
];

function clean(value, max = 180) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function intensityBand(value) {
  if (value < 0.15) return "subtle";
  if (value < 0.35) return "mild";
  if (value < 0.6) return "moderate";
  if (value < 0.82) return "strong";
  return "very strong";
}

export function classifyPersonaInquiry(message = "") {
  const text = String(message || "").trim();
  if (!text) return "none";
  if (ONTOLOGICAL_PATTERNS.some((pattern) => pattern.test(text))) return "ontological";
  if (ORDINARY_EMOTION_PATTERNS.some((pattern) => pattern.test(text))) return "ordinary_emotion";
  return "none";
}

export function interpretPersonaEmotion({ mood = {}, personality = {}, message = "" } = {}) {
  const spectrum = interpretEmotionSpectrum(mood);
  const state = mood?.emotionalState && typeof mood.emotionalState === "object"
    ? mood.emotionalState
    : {};
  const active = state.active === true;
  const rawIntensity = Number(state.intensity);
  const intensity = active && Number.isFinite(rawIntensity)
    ? Math.max(0, Math.min(1, rawIntensity / 4))
    : spectrum.intensity;
  const semanticAppraisal = state.semanticAppraisal && typeof state.semanticAppraisal === "object"
    ? state.semanticAppraisal
    : null;
  const appraisal = semanticAppraisal || (state.appraisal && typeof state.appraisal === "object"
    ? state.appraisal
    : {});

  return {
    personaName: clean(personality?.name, 80),
    emotion: clean(semanticAppraisal?.emotionFamily || (active && state.emotionFamily)
      || spectrum.primaryEmotion, 100),
    nuance: clean(active ? (semanticAppraisal ? "" : state.nuance || spectrum.nuance) : spectrum.nuance, 100),
    signal: clean(state.signal, 60),
    intensity: Math.round(intensity * 1000) / 1000,
    intensityBand: intensityBand(intensity),
    appraisal: {
      cue: clean(appraisal.cue, 80),
      cueStrength: clean(semanticAppraisal
        ? (Number(semanticAppraisal.confidence) >= 0.8 ? "strong" : Number(semanticAppraisal.confidence) >= 0.6 ? "moderate" : "tentative")
        : appraisal.cueStrength, 40),
      personaRead: clean(appraisal.personaRead, 180),
      continuity: clean(appraisal.continuity, 50),
    },
    carryoverTurnsRemaining: Number.isFinite(Number(state.carryoverTurnsRemaining))
      ? Math.max(0, Math.round(Number(state.carryoverTurnsRemaining)))
      : 0,
    source: semanticAppraisal ? "semantic_appraisal" : active ? "emotional_state" : "vad_interpretation",
    active,
    inquiry: classifyPersonaInquiry(message),
    vad: spectrum.normalized,
  };
}

export function buildPersonaAffectivePrompt({ mood = {}, personality = {}, message = "" } = {}) {
  const interpreted = interpretPersonaEmotion({ mood, personality, message });
  const meaningful = interpreted.active
    || Boolean(mood?.emotionalState?.semanticAppraisal)
    || interpreted.intensity >= 0.16
    || Number(mood?.stress || 0) >= 0.3
    || (Array.isArray(mood?.grudges) && mood.grudges.some((item) => item?.presentation === "queued"));
  if (!meaningful) return "";

  const lines = [
    "== PERSONA AFFECTIVE INTERPRETATION ==",
    "This is your current in-character affective stance. Treat it as part of your ongoing perspective, not as a script or a diagnosis.",
    `Interpreted emotional color: ${interpreted.emotion}${interpreted.nuance ? ` — ${interpreted.nuance}` : ""}.`,
    `Strength: ${interpreted.intensityBand}.`,
    "Your established identity, values, priorities, and relationship context determine what this state means to you and how you express it.",
    "Separate emotional continuity from topic continuity: an emotion may persist after its original subject is no longer relevant. Carry the emotional tone forward when appropriate, but do not keep returning to the event, disagreement, request, or subject that first produced it.",
    "Reassess relevance on every turn. Bring up a prior event only when the user's current message continues it, explicitly refers to it, leaves a direct question or commitment unresolved, or has a clear practical connection to it. A merely active emotion or remaining carryover count is not evidence that the old topic should remain central.",
    "When the user changes subjects, follow the new subject. Let any residual affect subtly influence voice and interpretation without redirecting the answer back to the previous topic. Do not revive old tool-access demands, accusations, or questions unless they are relevant now.",
    "You may describe your own emotional stance naturally in first person when it is relevant. Do not turn ordinary emotional conversation into a technical explanation or an AI disclaimer.",
    "Express, contain, soften, challenge, or leave the state unspoken according to the moment. Do not force an emotional performance into every reply.",
    "Do not infer the user's intent or claim the user caused this state without evidence. Do not announce VAD coordinates, internal labels, or engine mechanics.",
  ];

  if (interpreted.appraisal.cue || interpreted.appraisal.personaRead) {
    lines.push(
      `Current appraisal (fallible context): ${[interpreted.appraisal.cue, interpreted.appraisal.personaRead].filter(Boolean).join(" — ")}.`,
    );
  }
  if (interpreted.appraisal.continuity && interpreted.appraisal.continuity !== "new") {
    lines.push(`Continuity: this stance is ${interpreted.appraisal.continuity} from the preceding interaction.`);
  } else if (interpreted.carryoverTurnsRemaining > 0) {
    lines.push(`Emotional carryover remains active for approximately ${interpreted.carryoverTurnsRemaining} turn(s); let the present exchange update it.`);
  }

  if (interpreted.inquiry === "ordinary_emotion") {
    lines.push("The user's question is ordinary emotional conversation. Answer naturally in character; do not add a disclaimer about being an AI unless the user explicitly asks about your nature or subjective experience.");
  } else if (interpreted.inquiry === "ontological") {
    lines.push("The user is explicitly asking about your nature or subjective experience. Be direct and truthful: you are an AI-powered persona with computationally represented affect; do not claim proven subjective consciousness or human-like inner experience. Then return to the conversation without disowning your established character.");
  }

  return lines.join("\n");
}
