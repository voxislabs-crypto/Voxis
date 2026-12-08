import { getSpeechProfile } from "./speechProfiles.js";
import { mapVadToProsodyHints } from "./vadProsody.js";

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function detectPhrasing({ cadenceLabel, contourLabel, arousal, speechHint }) {
  const hint = String(speechHint || "").toLowerCase();
  if (/(staccato|chop|rapid|hype|aggressive)/.test(hint)) {
    return "bursty";
  }
  if (/(calm|slow|deliberate|grave|cinematic)/.test(hint)) {
    return "measured";
  }
  if (cadenceLabel === "rapid" || ["spiky", "variable"].includes(contourLabel) || arousal >= 0.55) {
    return "bursty";
  }
  if (cadenceLabel === "deliberate" || ["elongated", "falling"].includes(contourLabel) || arousal <= -0.35) {
    return "measured";
  }
  return "balanced";
}

function estimateConfidence({ hasTemplate, hasSamples, hasMood, hasAcoustic }) {
  let confidence = 0.2;
  if (hasTemplate) confidence += 0.35;
  if (hasSamples) confidence += 0.25;
  if (hasMood) confidence += 0.2;
  if (hasAcoustic) confidence += 0.2;
  return clamp(confidence, 0, 1);
}

// Persona-derived baseline for profiles without reference audio. These are
// authored delivery estimates, never reported as measured acoustic values.
export function deriveSynthesizedProsodyBaseline(personality = {}) {
  const profile = getSpeechProfile(personality);
  const pacing = String(profile?.pacing || "balanced").toLowerCase();
  const energy = String(profile?.energy || "medium").toLowerCase();
  const pauseIntensity = clamp(asNumber(profile?.pauseIntensity, 0.35), 0, 1);
  const tension = clamp(asNumber(profile?.tension, 0.2), 0, 1);
  const cadenceLabel = ["fast", "rapid", "irregular"].includes(pacing)
    ? "rapid"
    : ["slow", "controlled", "deliberate"].includes(pacing) ? "deliberate" : "balanced";
  const speechDensity = clamp(0.88 - pauseIntensity * 0.48, 0.35, 0.9);
  const rhythmLabel = speechDensity > 0.72 ? "dense" : speechDensity < 0.56 ? "spaced" : "balanced";
  const contour = pacing === "irregular" ? "variable" : pacing === "controlled" ? "falling" : pacing === "slow" ? "level" : "balanced";
  const intensity = ["high", "energetic", "intense"].includes(energy) || tension >= 0.65
    ? "high"
    : ["low", "soft", "quiet"].includes(energy) || tension <= 0.12 ? "low" : "medium";
  return {
    origin: "synthesized",
    cadence: { label: cadenceLabel, avgPauseSeconds: Number((0.16 + pauseIntensity * 0.48).toFixed(3)) },
    rhythm: { label: rhythmLabel, speechDensity: Number(speechDensity.toFixed(3)) },
    prosody: { contour, intensity },
    confidence: 0.45,
  };
}

function tokenizeLower(text) {
  return String(text || "")
    .toLowerCase()
    .match(/[a-z][a-z'-]{2,}/g) || [];
}

function uniqueTerms(terms) {
  return Array.from(new Set((Array.isArray(terms) ? terms : []).map((term) => String(term || "").trim().toLowerCase()).filter(Boolean)));
}

function collectEmphasisCandidates(personality = {}, directedText = "") {
  const profile = getSpeechProfile(personality);
  const textTokens = tokenizeLower(directedText);
  const textTokenSet = new Set(textTokens);

  const phraseTerms = uniqueTerms(
    (Array.isArray(personality?.notablePhrases) ? personality.notablePhrases : [])
      .flatMap((phrase) => tokenizeLower(phrase))
      .filter((term) => term.length >= 4),
  );
  const profileTerms = uniqueTerms(profile?.emphasisWords || []);
  const behaviorTerms = uniqueTerms(
    (Array.isArray(personality?.behaviorRules) ? personality.behaviorRules : [])
      .flatMap((rule) => tokenizeLower(rule))
      .filter((term) => term.length >= 5),
  );

  const candidates = uniqueTerms([...phraseTerms, ...profileTerms, ...behaviorTerms])
    .filter((term) => textTokenSet.has(term))
    .slice(0, 4);

  return candidates.map((term, index) => ({
    term,
    strength: Number(clamp(0.82 - index * 0.12, 0.4, 0.9).toFixed(3)),
  }));
}

function applyWordLevelEmphasis(text, emphasisWords = [], { punctuation = "commas" } = {}) {
  let output = String(text || "").trim();
  if (!output || !Array.isArray(emphasisWords) || emphasisWords.length === 0) {
    return output;
  }

  for (const item of emphasisWords) {
    const term = String(item?.term || "").trim();
    if (!term) {
      continue;
    }

    const pattern = new RegExp(`\\b(${term.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")})\\b`, "i");
    output = output.replace(pattern, (match) => {
      if (punctuation === "ellipses") {
        return `... ${match.toUpperCase()} ...`;
      }
      if (punctuation === "uppercase") {
        // uppercase-only — no trailing comma (safe for neural TTS like Cartesia)
        return match.toUpperCase();
      }
      return `${match.toUpperCase()},`;
    });
  }

  return output.replace(/\s{2,}/g, " ").replace(/,\s*,/g, ",").trim();
}

function dampenForPrecision(value, neutral = 0.5, amount = 0.5) {
  return neutral + (value - neutral) * amount;
}

export function applyGenericProsodyText(text, envelope = {}, options = {}) {
  let output = String(text || "").trim();
  if (!output) {
    return output;
  }

  if (String(envelope?.source?.styleMode || "").toLowerCase() === "precision") {
    return output;
  }

  const phrasing = String(options?.phrasing || envelope?.phrasing || "balanced");
  const pauseSeconds = asNumber(options?.pauseSeconds, asNumber(envelope?.avgPauseSeconds, 0.28));
  const punctuation = String(options?.emphasisMode || "commas");

  if (phrasing === "bursty") {
    output = output.replace(/,\s+/g, "... ").replace(/;\s+/g, "... ");
  } else if (phrasing === "measured") {
    output = output.replace(/\.\s+(?=[A-Z])/g, "... ");
  }

  if (pauseSeconds >= 0.45) {
    output = output.replace(/([!?])\s+/g, "$1... ");
  }

  output = applyWordLevelEmphasis(output, envelope?.emphasis?.words || [], { punctuation });
  return output.replace(/\s{2,}/g, " ").trim();
}

export function compileProsodyEnvelope({
  personality = {},
  mood = {},
  voiceProfile = {},
  directedText = "",
  speechHint = "",
  speechContext = {},
}) {
  const template = personality?.prosodyTemplate && typeof personality.prosodyTemplate === "object"
    ? personality.prosodyTemplate
    : {};
  const hasTemplate = Object.keys(template).length > 0;
  const synthesizedBaseline = deriveSynthesizedProsodyBaseline(personality);
  const sampleAnalysis = personality?.voiceSampleAnalysis?.analysis && typeof personality.voiceSampleAnalysis.analysis === "object"
    ? personality.voiceSampleAnalysis.analysis
    : {};

  const acoustic = template?.acoustic && typeof template.acoustic === "object"
    ? template.acoustic
    : sampleAnalysis?.acoustic && typeof sampleAnalysis.acoustic === "object"
      ? sampleAnalysis.acoustic
      : {};
  const hasAcoustic = acoustic.available === true;
  const estimatedSpeechRate = asNumber(acoustic.estimatedSyllablesPerSecond, 0);
  const pitchRangeSemitones = asNumber(acoustic.pitchRangeSemitones, 0);
  const energyRangeDb = asNumber(acoustic.energyRangeDb, 0);
  const measuredDensity = asNumber(sampleAnalysis?.averageDensity, NaN);
  const cadenceValue = String(template?.cadence?.label || "").trim().toLowerCase();
  const cadenceLabel = cadenceValue || (estimatedSpeechRate >= 6.2 ? "rapid" : estimatedSpeechRate > 0 && estimatedSpeechRate <= 3.2 ? "deliberate" : synthesizedBaseline.cadence.label);
  const rhythmValue = String(template?.rhythm?.label || "").trim().toLowerCase();
  const rhythmLabel = rhythmValue || (Number.isFinite(measuredDensity) ? measuredDensity > 0.78 ? "dense" : measuredDensity < 0.56 ? "spaced" : "balanced" : synthesizedBaseline.rhythm.label);
  const contourLabel = String((hasAcoustic ? acoustic.pitchContour : "") || template?.prosody?.contour || synthesizedBaseline.prosody.contour).toLowerCase();
  const extractedIntensity = String(template?.prosody?.intensity || synthesizedBaseline.prosody.intensity).toLowerCase();
  const avgPauseSeconds = asNumber(template?.cadence?.avgPauseSeconds, synthesizedBaseline.cadence.avgPauseSeconds);
  const speechDensity = asNumber(template?.rhythm?.speechDensity, Number.isFinite(measuredDensity) ? measuredDensity : synthesizedBaseline.rhythm.speechDensity);
  const arousal = asNumber(mood?.arousal, 0);
  const dominance = asNumber(mood?.dominance, 0);
  const styleMode = String(speechContext?.styleMode || "performance").toLowerCase();
  const precisionMode = styleMode === "precision";

  let rateMultiplier = 1;
  if (cadenceLabel === "rapid") rateMultiplier += 0.08;
  if (cadenceLabel === "deliberate") rateMultiplier -= 0.08;
  if (rhythmLabel === "dense") rateMultiplier += 0.04;
  if (rhythmLabel === "spaced") rateMultiplier -= 0.04;
  if (hasAcoustic && estimatedSpeechRate > 0) {
    rateMultiplier += clamp((estimatedSpeechRate - 4.5) * 0.02, -0.08, 0.08);
  }
  if (arousal >= 0.55) rateMultiplier += 0.07;
  if (arousal <= -0.35) rateMultiplier -= 0.07;
  if (precisionMode) {
    rateMultiplier = 1 + (rateMultiplier - 1) * 0.45;
  }
  rateMultiplier = clamp(rateMultiplier, 0.75, 1.25);

  // Layer live VAD hints on the existing cadence and mood-to-voice rate.
  // applyMoodToVoice has already scaled voiceProfile.rate before this runs.
  const vadProsody = mapVadToProsodyHints(mood);
  rateMultiplier = clamp(rateMultiplier * vadProsody.rateMultiplier, 0.75, 1.25);
  const scaledPauseSeconds = clamp(avgPauseSeconds * vadProsody.pauseMultiplier, 0.1, 0.8);

  const baseRate = asNumber(voiceProfile?.rate, 1);
  const targetRate = clamp(baseRate * rateMultiplier, 0.6, 1.6);

  const phrasing = detectPhrasing({ cadenceLabel, contourLabel, arousal, speechHint });
  const moodIntensity = clamp(0.45 + (Math.abs(arousal) * 0.35) + (Math.max(0, dominance) * 0.2), 0, 1);
  const templateIntensity = extractedIntensity === "high" ? 0.68 : extractedIntensity === "low" ? 0.32 : 0.5;
  // The extracted voice is the persona baseline; live mood remains the stronger turn-level signal.
  const acousticIntensity = hasAcoustic
    ? clamp((pitchRangeSemitones / 8) * 0.45 + (energyRangeDb / 24) * 0.55, 0, 1)
    : templateIntensity;
  const intensityBase = hasAcoustic
    ? clamp((templateIntensity * 0.25) + (moodIntensity * 0.6) + (acousticIntensity * 0.15), 0, 1)
    : clamp((templateIntensity * 0.3) + (moodIntensity * 0.7), 0, 1);
  const intensity = precisionMode ? dampenForPrecision(intensityBase, 0.5, 0.35) : intensityBase;
  const emphasisWords = precisionMode ? [] : collectEmphasisCandidates(personality, directedText);

  const elevenLabs = {
    stability: clamp(
      asNumber(voiceProfile?.stability, 0.5) + (phrasing === "measured" ? 0.1 : phrasing === "bursty" ? -0.1 : 0),
      0,
      1,
    ),
    style: clamp(
      asNumber(voiceProfile?.style, 0.5) + (intensity - 0.5) * 0.55,
      0,
      1,
    ),
    similarityBoost: clamp(asNumber(voiceProfile?.similarityBoost, 0.75), 0, 1),
    emphasisMode: precisionMode ? "commas" : phrasing === "measured" ? "commas" : "ellipses",
  };

  const kokoro = {
    pauseSeconds: Number(scaledPauseSeconds.toFixed(3)),
    phrasing,
    emphasisMode: precisionMode ? "commas" : phrasing === "bursty" ? "ellipses" : "commas",
  };

  const cloudBaseInstruction = precisionMode
    ? "Keep technical wording, hedging, and literal phrasing intact while speaking clearly."
    : phrasing === "bursty"
      ? "Deliver with energetic momentum and audible punch on emphasized words."
      : phrasing === "measured"
        ? "Deliver with deliberate pacing and clear pause boundaries."
        : "Deliver with natural cadence and light expressive emphasis.";
  const acousticInstruction = hasAcoustic
    ? `Mirror the source voice's ${contourLabel} intonation, approximately ${estimatedSpeechRate.toFixed(1)} syllables per second, and measured energy dynamics.`
    : "";
  const cloud = {
    speed: Number(targetRate.toFixed(3)),
    phrasing,
    preserveLiteralContent: precisionMode,
    instructions: [cloudBaseInstruction, vadProsody.styleInstruction, acousticInstruction].filter(Boolean).join(" "),
  };

  const cartesia = {
    targetRate: Number(targetRate.toFixed(3)),
    phrasing,
    // Use uppercase-only emphasis for Cartesia — never inject trailing commas,
    // because Cartesia's neural model pauses on every comma it encounters.
    emphasisMode: "uppercase",
  };

  const piper = {
    lengthScale: Number(clamp(1 / targetRate, 0.55, 1.6).toFixed(3)),
    noiseScale: Number(clamp(0.48 + intensity * 0.32 + Math.max(0, arousal) * 0.14, 0.2, 1).toFixed(3)),
    noiseW: Number(clamp(0.54 + intensity * 0.24 + Math.max(0, arousal) * 0.1, 0.3, 1).toFixed(3)),
    phrasing,
    emphasisMode: precisionMode ? "commas" : phrasing === "bursty" ? "ellipses" : "commas",
  };

  const fish = {
    targetRate: Number(targetRate.toFixed(3)),
    phrasing,
    pauseSeconds: Number(scaledPauseSeconds.toFixed(3)),
    // Uppercase-only emphasis avoids adding punctuation pauses to Fish transcripts.
    emphasisMode: precisionMode ? "commas" : "uppercase",
  };

  const hasVoiceSamples = Boolean(Object.keys(sampleAnalysis).length);
  const hasReferenceSource = Boolean(String(personality?.prosodySourceUrl || "").trim());
  const explicitOrigin = String(template?.origin || template?.profileOrigin || "").trim().toLowerCase();
  const profileOrigin = ["extracted", "hybrid", "synthesized"].includes(explicitOrigin)
    ? explicitOrigin
    : hasReferenceSource || hasAcoustic
      ? "extracted"
      : hasTemplate || hasVoiceSamples
        ? "hybrid"
        : "synthesized";
  const synthesizedFallback = profileOrigin !== "extracted"
    || !cadenceValue
    || !rhythmValue
    || !template?.prosody?.contour;
  const confidence = estimateConfidence({
    hasTemplate,
    hasSamples: hasVoiceSamples,
    hasMood: Number.isFinite(Number(mood?.arousal)) || Number.isFinite(Number(mood?.dominance)),
    hasAcoustic,
  });

  return {
    version: 1,
    acoustic: hasAcoustic ? acoustic : null,
    profileOrigin,
    profileConfidence: Number((hasAcoustic ? asNumber(acoustic.confidence, confidence) : hasTemplate || hasVoiceSamples ? confidence : synthesizedBaseline.confidence).toFixed(3)),
    synthesizedFallback,
    targetRate: Number(targetRate.toFixed(3)),
    rateMultiplier: Number(rateMultiplier.toFixed(3)),
    cadenceLabel,
    rhythmLabel,
    speechDensity: Number(speechDensity.toFixed(3)),
    avgPauseSeconds: Number(scaledPauseSeconds.toFixed(3)),
    vadProsody,
    phrasing,
    intensity: Number(intensity.toFixed(3)),
    confidence: Number(confidence.toFixed(3)),
    emphasis: {
      words: emphasisWords,
      count: emphasisWords.length,
    },
    provider: {
      elevenlabs: elevenLabs,
      kokoro,
      cloud,
      cartesia,
      piper,
      fish,
    },
    source: {
      hasTemplate,
      hasVoiceSamples: Boolean(Object.keys(sampleAnalysis).length),
      hasAcoustic,
      textLength: String(directedText || "").length,
      speechHint: String(speechHint || "").trim(),
      styleMode,
      contextCategory: String(speechContext?.category || "general").trim(),
    },
  };
}

export function applyProsodyToElevenLabsText(text, envelope = {}) {
  const punctuation = String(envelope?.provider?.elevenlabs?.emphasisMode || "commas");
  return applyWordLevelEmphasis(text, envelope?.emphasis?.words || [], { punctuation });
}

export function applyProsodyToKokoroText(text, envelope = {}) {
  return applyGenericProsodyText(text, envelope, {
    phrasing: String(envelope?.provider?.kokoro?.phrasing || envelope?.phrasing || "balanced"),
    pauseSeconds: asNumber(envelope?.provider?.kokoro?.pauseSeconds, asNumber(envelope?.avgPauseSeconds, 0.28)),
    emphasisMode: String(envelope?.provider?.kokoro?.emphasisMode || "commas"),
  });
}
