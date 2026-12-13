import { getSpeechProfile } from "./speechProfiles.js";
import { isValidSfxTag, getAvailableSfxTags, normalizeSfxTag } from "./sfxCacheService.js";
import { evaluateSfxCue } from "./sfxCueOrchestrator.js";

const DEFAULT_STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "but",
  "if",
  "then",
  "that",
  "this",
  "with",
  "from",
  "your",
  "their",
  "about",
  "into",
  "just",
  "really",
  "very",
]);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hashString(input) {
  let hash = 2166136261;
  const text = String(input || "");

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }

  return (hash >>> 0) / 4294967295;
}

function shouldInject(seed, threshold) {
  return hashString(seed) <= threshold;
}

/**
 * Normalize explicit SFX cues that the LLM may have emitted inside the
 * response text (e.g. *BUUUUUURP*, *BRAAAP*, (urrrp), BURP!) into [SFX:tag]
 * markers. These get stripped before TTS and turned into timeline events
 * so the actual sound plays instead of the persona "saying" the word.
 *
 * Uses a single capture + replacer approach so new spellings are easy to add
 * without a bunch of separate regex lines.
 */
function normalizeExplicitSfxCues(text, allowedTags = []) {
  let t = String(text || "");
  const allowed = new Set(allowedTags.map((tag) => normalizeSfxTag(tag)).filter(isValidSfxTag));
  const isAllowed = (tag) => {
    const normalized = normalizeSfxTag(tag);
    if (!isValidSfxTag(normalized)) return false;
    if (allowed.has(normalized)) return true;
    return allowed.has("burp") && ["braap", "urrrp", "long_burp"].includes(normalized);
  };

  // Helper: decide which SFX tag based on the captured burp-like word.
  // Supports extended spellings (BUUUURP, BRAAAAP, URRRRP, etc.)
  function getBurpSfxTag(word) {
    const lower = String(word || "").toLowerCase().replace(/[^a-z]/g, "");
    if (/braa+p|braap/.test(lower)) return "braap";
    if (/urr+rp|urrrp/.test(lower)) return "urrrp";
    if (/buu+rp|buuurp|longburp/.test(lower)) return "long_burp";
    return "burp";
  }

  const burpReplacer = (match, word) => {
    const lower = String(word || "").toLowerCase();
    if (!/(burp|belch|braa|urr|brr|buu)/.test(lower)) {
      return match; // not a burp cue, leave it alone
    }
    const tag = getBurpSfxTag(word);
    return isAllowed(tag) ? `[SFX:${tag}]` : match;
  };

  // Asterisked: *BUUUUUURP*, *BRAAAP*, etc.
  t = t.replace(/\*+[\s*]*([a-zA-Z]+)[\s!?.*]*\*+/gi, burpReplacer);

  // (burp), [BRAAAP], etc.
  t = t.replace(/[\(\[]\s*([a-zA-Z]+)\s*[\)\]]/gi, burpReplacer);

  // <burp>
  t = t.replace(/<([a-zA-Z]+)>/gi, burpReplacer);

  // Bare words — using a combined pattern + capture as suggested
  t = t.replace(/(?<!SFX:)\b(BUUU+RP|BRAAA+P|URRR+P|BRRR+RP|BURP|BELCH|BRAAP|URRRP)\b/gi, burpReplacer);

  // Semantic stage directions are converted into markers only when the persona allowlist permits them.
  t = t.replace(/\b(?:low\s+)?(?:sultry|seductive)\s+laugh(?:ter)?\b/gim, (match) => (
    isAllowed("low_sultry_laugh") ? "[SFX:low_sultry_laugh]" : match
  ));

  // giggle / chuckle
  t = t.replace(/\*+\s*(giggle|giggle+|chuckle)\s*\*+/gi, (match) => (
    isAllowed("giggle") ? "[SFX:giggle]" : match
  ));
  t = t.replace(/[\(\[]\s*(giggle|chuckle)\s*[\)\]]/gi, (match) => (
    isAllowed("giggle") ? "[SFX:giggle]" : match
  ));
  t = t.replace(
    /(<pause\s*=\s*\d+(?:\s*\.\s*\d+)?s?\s*>\s*)?\[SFX:([a-zA-Z0-9_-]+)\](\s*<pause\s*=\s*\d+(?:\s*\.\s*\d+)?s?\s*>)?/gi,
    (match, pauseBefore, tag, pauseAfter) => (
      isAllowed(tag) ? `${pauseBefore || ""}[SFX:${normalizeSfxTag(tag)}]${pauseAfter || ""}` : ""
    ),
  );
  return t;
}

function shouldInjectNotablePhrase(options = {}) {
  const channel = String(options?.channel || "").trim().toLowerCase();
  const ttsEngine = String(options?.ttsEngine || "").trim().toLowerCase();

  // V1 safety: avoid catchphrase append for Kokoro synthesis, which can add
  // extra sentence chunks and increase already-slow local CPU latency.
  if (channel === "tts" && ttsEngine === "kokoro") {
    return false;
  }

  return true;
}

function detectEmotionLabel({ mood = {}, signals = {} } = {}) {
  const arousal = Number(mood?.arousal);
  const dominance = Number(mood?.dominance);

  if (Number.isFinite(arousal) && arousal >= 0.55) {
    return signals?.sarcastic ? "playful" : "excited";
  }

  if (Number.isFinite(arousal) && arousal <= -0.35) {
    return "calm";
  }

  if (Number.isFinite(dominance) && dominance >= 0.5) {
    return "assertive";
  }

  return "neutral";
}

function normalizeMood(personality = {}, moodOverride = null) {
  if (moodOverride && typeof moodOverride === "object") {
    return moodOverride;
  }

  if (personality.moodState && typeof personality.moodState === "object") {
    return personality.moodState;
  }

  if (personality.moodBaseline && typeof personality.moodBaseline === "object") {
    return personality.moodBaseline;
  }

  return {};
}

function collectSignals(personality = {}, profile = null) {
  const traits = asArray(personality.traits).map((item) => String(item || "").toLowerCase());
  const behaviorRules = asArray(personality.behaviorRules).map((item) => String(item || "").toLowerCase());
  const expressionRules = asArray(personality.expressionStyle?.rules).map((item) => String(item || "").toLowerCase());
  const speechStyle = String(personality.speechStyle || "").toLowerCase();
  const sentenceStyle = String(personality.expressionStyle?.sentenceStyle || "").toLowerCase();
  const energy = String(personality.expressionStyle?.energy || "medium").toLowerCase();

  const joined = [speechStyle, sentenceStyle, ...traits, ...behaviorRules, ...expressionRules].join(" ");

  return {
    sarcastic: Boolean(profile?.flags?.sarcastic) || /sarcastic|dry wit|snark|mocking/.test(joined),
    dramatic: Boolean(profile?.flags?.villain) || /dramatic|theatrical|menace|showman/.test(joined),
    chaotic: Boolean(profile?.flags?.chaotic) || /chaotic|bursty|erratic|unpredictable/.test(joined),
    assertive: /assertive|dominant|commanding|confident/.test(joined),
    calm: Boolean(profile?.flags?.calm) || /calm|measured|soft|gentle|deliberate/.test(joined),
    energy,
  };
}

function collectEmphasisTerms(personality = {}) {
  const phraseWords = asArray(personality.notablePhrases)
    .flatMap((phrase) => String(phrase || "").split(/\s+/g))
    .map((word) => word.replace(/[^a-zA-Z']/g, "").toLowerCase())
    .filter((word) => word.length >= 5 && !DEFAULT_STOP_WORDS.has(word));

  const behaviorWords = asArray(personality.behaviorRules)
    .flatMap((rule) => String(rule || "").split(/\s+/g))
    .map((word) => word.replace(/[^a-zA-Z']/g, "").toLowerCase())
    .filter((word) => word.length >= 6 && !DEFAULT_STOP_WORDS.has(word));

  const baseWords = ["exactly", "obviously", "clearly", "never", "always", "listen", "genius"];

  return Array.from(new Set([...baseWords, ...phraseWords, ...behaviorWords])).slice(0, 12);
}

function emphasizeTerms(text, terms, maxReplacements = 3) {
  let output = text;
  let replacements = 0;

  for (const term of terms) {
    if (replacements >= maxReplacements) {
      break;
    }

    const pattern = new RegExp(`\\b${term}\\b`, "gi");
    output = output.replace(pattern, (match) => {
      if (replacements >= maxReplacements) {
        return match;
      }

      replacements += 1;
      return match.toUpperCase();
    });
  }

  return output;
}

function markerEvents(text) {
  const events = [];
  const source = String(text || "");
  const origLen = source.length || 1;
  const markerRegex = /(?:<pause\s*=\s*(\d+(?:\s*\.\s*\d+)?)s?\s*>\s*)?\[SFX:([a-zA-Z0-9_-]+)\](?:\s*<pause\s*=\s*(\d+(?:\s*\.\s*\d+)?)s?\s*>)?/gi;
  let match;
  while ((match = markerRegex.exec(source)) !== null) {
    const tag = normalizeSfxTag(match[2]) || String(match[2] || "").trim();
    if (!tag) {
      continue;
    }
    const pauseSeconds = Number(String(match[1] ?? match[3] ?? "").replace(/\s+/g, ""));
    const pauseBeforeMs = match[1] === undefined && match[3] === undefined
      ? 0
      : Math.min(2000, Math.max(0, Math.round(pauseSeconds * 1000)));
    events.push({
      tag,
      position: "inline",
      progress: Number(Math.min(0.98, Math.max(0.02, match.index / origLen)).toFixed(3)),
      ...(pauseBeforeMs > 0 ? { pauseBeforeMs } : {}),
    });
  }
  return events;
}

function stripSpeechMarkup(text) {
  const markers = [];
  const protectedText = String(text || "").replace(/\[SFX:[^\]]+\]/gi, (match) => {
    const token = `\u0000${markers.length}\u0000`;
    markers.push(match);
    return token;
  });
  const stripped = protectedText
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/_([^_\n]+)_/g, "$1")
    .replace(/`[^`\n]+`/g, (match) => match.slice(1, -1))
.replace(/<pause\s*=\s*\d+(?:\s*\.\s*\d+)?s?\s*>/gi, "")
    .replace(/^#{1,6}\s+/gm, "");
  return stripped.replace(/\u0000(\d+)\u0000/g, (_match, index) => markers[Number(index)] || "");
}

/**
 * Builds the expressive display variant of speech.
 * Applied on top of the already-stylized `speech` string.
 * Returns `null` when no visual transformation is produced (avoids displaying duplicates).
 */
function buildExpressiveText(speech, emotion, signals, mood) {
  if (!speech) return null;

  let out = speech;
  const arousal = Number(mood?.arousal);

  // High arousal / excited: amplify terminal punctuation
  if (emotion === "excited" || (Number.isFinite(arousal) && arousal >= 0.65)) {
    out = out.replace(/!$/, "!!");
    // Upgrade a plain sentence-final period to ! for very high arousal
    if (Number.isFinite(arousal) && arousal >= 0.75) {
      out = out.replace(/([a-z])\.$/i, "$1!");
    }
  }

  // Chaotic: replace ellipsis pauses with em-dashes for visual punch
  if (signals.chaotic) {
    out = out.replace(/\.\.\. /g, " — ");
  }

  // Dramatic: trailing period becomes an em-dash
  if (signals.dramatic && out.endsWith(".")) {
    out = `${out.slice(0, -1)}—`;
  }

  // Sarcastic: append trailing ellipsis when there isn't one, suggesting dry trailing thought
  if (signals.sarcastic && !out.endsWith("...") && !out.endsWith("—")) {
    out = `${out}...`;
  }

  // Calm: soften any terminal ! to ...
  if (signals.calm && out.endsWith("!") && !out.endsWith("!!")) {
    out = `${out.slice(0, -1)}...`;
  }

  // Return null when unchanged — no point sending an identical string
  return out !== speech ? out : null;
}

function inferExpressiveStyle(emotion, signals) {
  const styles = [];
  if (signals.chaotic) styles.push("chaotic");
  if (signals.dramatic) styles.push("dramatic");
  if (signals.sarcastic) styles.push("dry");
  if (signals.calm) styles.push("measured");
  if (signals.assertive) styles.push("sharp");
  if (emotion === "excited") styles.push("excited");
  if (emotion === "playful") styles.push("playful");
  return styles.length ? styles : ["neutral"];
}

function calculateExpressiveIntensity(mood, signals) {
  let base = 0.3;
  const arousal = Number(mood?.arousal);
  const dominance = Number(mood?.dominance);
  if (Number.isFinite(arousal)) base += Math.abs(arousal) * 0.4;
  if (Number.isFinite(dominance) && dominance > 0) base += dominance * 0.15;
  if (signals.dramatic) base += 0.1;
  if (signals.chaotic) base += 0.1;
  return Math.max(0, Math.min(1, base));
}

function buildVoiceTagEvent(signals = {}, emotion = "neutral") {
  if (signals.sarcastic) {
    return {
      type: "voice-tag",
      tag: "dry-wit",
      delivery: "overlay",
      intensity: 0.58,
      emotion,
    };
  }

  if (signals.chaotic) {
    return {
      type: "voice-tag",
      tag: "chaotic-burst",
      delivery: "overlay",
      intensity: 0.66,
      emotion,
    };
  }

  if (signals.dramatic) {
    return {
      type: "voice-tag",
      tag: "dramatic-rise",
      delivery: "overlay",
      intensity: 0.62,
      emotion,
    };
  }

  if (signals.assertive) {
    return {
      type: "voice-tag",
      tag: "assertive-tone",
      delivery: "overlay",
      intensity: 0.7,
      emotion,
    };
  }

  if (signals.calm) {
    return {
      type: "voice-tag",
      tag: "calm-focus",
      delivery: "overlay",
      intensity: 0.4,
      emotion,
    };
  }

  return null;
}

function buildPersonalityEvents({ injectedPhrase, appendInjectedPhrase, channel, emotion, signals }) {
  const events = [];

  if (injectedPhrase) {
    events.push({
      type: "catchphrase",
      text: injectedPhrase,
      delivery: appendInjectedPhrase ? "spoken" : "overlay",
      spoken: Boolean(appendInjectedPhrase),
      channel: String(channel || "tts"),
      intensity: 0.62,
    });
  }

  const voiceTagEvent = buildVoiceTagEvent(signals, emotion);
  if (voiceTagEvent) {
    events.push(voiceTagEvent);
  }

  return events;
}

/**
 * Inject SFX markers into speech based on persona's vocalMannerisms configuration
 * @param {string} text - The speech text
 * @param {object} personality - The personality object
 * @param {string} inputSeed - Seed for deterministic RNG
 * @param {boolean} precisionMode - Whether precision mode is enabled
 * @returns {object} { text: string, sfxEvents: array }
 */
function injectContextualSfxMarker(text, selected) {
  const source = String(text || "");
  const tag = normalizeSfxTag(selected?.tag);
  if (!source || !tag || !isValidSfxTag(tag)) return { text: source, applied: false };
  const sentence = String(selected?.sentence || "").trim();
  const searchable = sentence.replace(/[.!?]+$/, "").trim();
  let insertAt = searchable ? source.toLowerCase().indexOf(searchable.toLowerCase()) : -1;
  if (insertAt >= 0) {
    insertAt += searchable.length;
    while (insertAt < source.length && /[.!?…]/.test(source[insertAt])) insertAt += 1;
  } else {
    insertAt = Math.max(0, Math.min(source.length, Math.round(Number(selected?.progress || 0.5) * source.length)));
    while (insertAt < source.length && !/\s/.test(source[insertAt])) insertAt += 1;
  }
  const marker = ` [SFX:${tag}]`;
  return {
    text: `${source.slice(0, insertAt).trimEnd()}${marker}${source.slice(insertAt)}`,
    applied: true,
  };
}

function injectSfxMarkers(text, personality, inputSeed, precisionMode) {
  const vocalMannerisms = personality.vocalMannerisms || {};
  const sfxTags = Array.isArray(vocalMannerisms.sfxTags) ? vocalMannerisms.sfxTags : [];
  const sfxFrequency = Number(vocalMannerisms.sfxFrequency) ?? 0.25;
  const sfxPlacement = String(vocalMannerisms.sfxPlacement || "random").toLowerCase();

  // Filter to valid SFX tags only
  const validTags = Array.from(new Set(
    sfxTags
      .map((tag) => normalizeSfxTag(tag))
      .filter((tag) => isValidSfxTag(tag)),
  ));

  if (!validTags.length || precisionMode || vocalMannerisms.sfxMode === "contextual") {
    return { text, sfxEvents: [] };
  }

  // Determine if SFX should be injected based on frequency
  if (!shouldInject(`${inputSeed}:sfx`, sfxFrequency)) {
    return { text, sfxEvents: [] };
  }

  // Select a random SFX tag from valid tags
  const tagIndex = Math.floor(hashString(`${inputSeed}:sfx:tag`) * validTags.length);
  const selectedTag = validTags[tagIndex];
  // For burp we force "throughout" so it happens during speech, not as a leading "before" that sounds like it plays before the reply starts.
  let effectivePlacement = sfxPlacement;
  if (selectedTag === "burp") {
    effectivePlacement = "throughout";
  } else if (sfxPlacement === "random") {
    effectivePlacement = "random";
  }

  const sfxEvents = [];
  let output = text;

  // Handle placement modes
  switch (effectivePlacement) {
    case "start":
      output = `[SFX:${selectedTag}] ${output}`;
      sfxEvents.push({ tag: selectedTag, position: "before", ms: 0 });
      break;

    case "end":
      output = `${output} [SFX:${selectedTag}]`;
      sfxEvents.push({ tag: selectedTag, position: "after", ms: 0 });
      break;

    case "throughout": {
      // Split into sentences and inject randomly throughout.
      // For burp (drunk Rick style) we use higher density so multiple burps can happen while speaking.
      const sentences = output.split(/(?<=[.!?])\s+/);
      const factor = (selectedTag === "burp") ? 0.6 : 0.3;
      const injectCount = Math.max(1, Math.floor(sentences.length * factor));
      const injectIndices = new Set();
      const sentenceCharCounts = sentences.map((sentence) => String(sentence || "").length);
      const totalChars = sentenceCharCounts.reduce((sum, len) => sum + len, 0) || 1;
      const target = Math.min(injectCount, sentences.length);
      let attempts = 0;
      const attemptLimit = Math.max(target * 8, target + 4);

      // The hash is deterministic. If a pick lands on a sentence already chosen,
      // the old seed stayed the same and this loop never finished.
      while (injectIndices.size < target && attempts < attemptLimit) {
        const attempt = attempts;
        attempts += 1;
        let idx = Math.floor(hashString(`${inputSeed}:sfx:throughout:${attempt}`) * sentences.length);
        // For burps, try to avoid putting the very first one at sentence 0 so it doesn't always feel "at the beginning"
        if (selectedTag === "burp" && idx === 0 && sentences.length > 2 && injectIndices.size === 0) {
          idx = 1 + Math.floor(hashString(`${inputSeed}:sfx:throughout:shift:${attempt}`) * (sentences.length - 1));
        }
        if (idx >= 0 && idx < sentences.length) {
          injectIndices.add(idx);
        }
      }

      injectIndices.forEach((idx) => {
        if (sentences[idx]) {
          sentences[idx] = `[SFX:${selectedTag}] ${sentences[idx]}`;
          const charOffset = sentenceCharCounts
            .slice(0, idx)
            .reduce((sum, len) => sum + len, 0);
          // Slightly earlier insertion point within the sentence for more natural "interrupting" burps
          // (prevents feeling like it always comes after the first 1-2 words).
          const progress = Math.max(0, Math.min(0.98, (charOffset + (sentenceCharCounts[idx] * 0.12)) / totalChars));
          sfxEvents.push({
            tag: selectedTag,
            position: "throughout",
            wordIndex: idx,
            sentenceIndex: idx,
            progress: Number(progress.toFixed(3)),
          });
        }
      });

      output = sentences.join(" ");
      break;
    }

    case "random":
    default:
      // Random position: 50% chance at start, 50% at end
      const atStart = hashString(`${inputSeed}:sfx:random`) < 0.5;
      if (atStart) {
        output = `[SFX:${selectedTag}] ${output}`;
        sfxEvents.push({ tag: selectedTag, position: "before", ms: 0 });
      } else {
        output = `${output} [SFX:${selectedTag}]`;
        sfxEvents.push({ tag: selectedTag, position: "after", ms: 0 });
      }
      break;
  }

  return { text: output, sfxEvents };
}

export function buildSpeechPacket(rawText, personality = {}, moodOverride = null, options = {}) {
  const rawInput = String(rawText || "").replace(/\s+/g, " ").trim();
  const isRick = String(personality.name || "").toLowerCase().includes("rick");
  const hasSfxTags = Array.isArray(personality.vocalMannerisms?.sfxTags)
    && personality.vocalMannerisms.sfxTags.length > 0;
  const workingPersonality = (isRick && !hasSfxTags)
    ? {
        ...personality,
        vocalMannerisms: {
          ...(personality.vocalMannerisms || {}),
          sfxTags: ["burp"],
          sfxFrequency: 0.28,
          sfxPlacement: "random",
        },
      }
    : personality;
  const allowedSfxTags = Array.isArray(workingPersonality.vocalMannerisms?.sfxTags)
    ? workingPersonality.vocalMannerisms.sfxTags
    : [];
  const input = normalizeExplicitSfxCues(rawInput, allowedSfxTags);
  if (!input) {
    return {
      speech: "",
      emotion: "neutral",
      expressive: { text: null, style: ["neutral"], intensity: 0 },
      events: [],
      overlays: [],
      sfx: [],
      gestures: [],
      injectedPhrase: null,
      tts: {
        enabled: true,
        priority: String(options?.priority || "normal"),
        channel: String(options?.channel || "tts"),
        engine: String(options?.ttsEngine || "auto"),
      },
    };
  }

  const mood = normalizeMood(personality, moodOverride);
  const profile = getSpeechProfile(personality);
  const styleMode = String(options?.styleMode || "performance").trim().toLowerCase();
  const precisionMode = styleMode === "precision";
  const channel = String(options?.channel || "tts").trim().toLowerCase();
  const appendInjectedPhrase = options?.appendInjectedPhrase !== false;
  const ttsEngine = String(options?.ttsEngine || "auto").trim().toLowerCase();
  const arousal = Number(mood.arousal);
  const dominance = Number(mood.dominance);
  const signals = collectSignals(personality, profile);
  const isHighArousal = Number.isFinite(arousal) && arousal >= 0.55;
  const isLowArousal = Number.isFinite(arousal) && arousal <= -0.3;
  const isHighDominance = Number.isFinite(dominance) && dominance >= 0.35;

  let output = input;

  if (!precisionMode && (signals.chaotic || signals.energy === "very_high" || isHighArousal || profile.pacing === "fast")) {
    output = output.replace(/,\s*/g, "... ").replace(/;\s*/g, "... ");
  }

  if (!precisionMode && signals.sarcastic) {
    output = output.replace(/\b(yeah|sure|right|okay|fine)\b(?!\.\.\.)/gi, "$1...");
  }

  if (!precisionMode && (signals.calm || signals.energy === "low" || isLowArousal)) {
    output = output.replace(/!+/g, ".").replace(/\?{2,}/g, "?");
    output = output.replace(/\.\s+(?=[A-Z])/g, "... ");
    if (output.endsWith(".")) {
      output = `${output.slice(0, -1)}...`;
    }
  }

  if (!precisionMode && (signals.assertive || signals.dramatic || isHighDominance)) {
    const emphasisTerms = Array.from(new Set([
      ...collectEmphasisTerms(personality),
      ...asArray(profile.emphasisWords).map((term) => String(term || "").toLowerCase()),
    ]));
    output = emphasizeTerms(output, emphasisTerms, 4);
  }

  if (!precisionMode && (signals.energy === "very_high" || isHighArousal)) {
    output = output.replace(/\.\s+(?=[A-Z])/g, "! ");
    if (output.endsWith(".")) {
      output = `${output.slice(0, -1)}!`;
    }
  }

  if (!precisionMode && Number.isFinite(dominance) && dominance > 0.5) {
    output = output.replace(/\b(i think|maybe|perhaps)\b/gi, "").replace(/\s{2,}/g, " ");
  }

  if (!precisionMode && Number.isFinite(dominance) && dominance < -0.4) {
    output = output.replace(/\./g, "...");
  }

  const notablePhrases = asArray(personality.notablePhrases)
    .map((item) => String(item || "").trim())
    .filter(Boolean);

  const shouldAppendNotablePhrase = shouldInjectNotablePhrase({
    channel,
    ttsEngine,
  });

  let injectedPhrase = null;

  if (!precisionMode && shouldAppendNotablePhrase && notablePhrases.length > 0) {
    const injectSeed = `${personality.name || "anon"}:${input}`;
    if (shouldInject(injectSeed, 0.3)) {
      const index = Math.floor(hashString(`${injectSeed}:idx`) * notablePhrases.length);
      injectedPhrase = notablePhrases[index];
      if (appendInjectedPhrase) {
        output = `${output} ${injectedPhrase}`.trim();
      }
    }
  }

  const lowerTraits = asArray(personality.traits).map((item) => String(item || "").toLowerCase());
  const isErratic = lowerTraits.includes("erratic") || lowerTraits.includes("unstable");
  if (!precisionMode && isErratic && shouldInject(`${input}:stutter`, 0.2)) {
    output = output.replace(/\b([A-Za-z][A-Za-z']{3,})\b/, (word) => `${word[0]}-${word}`);
  }

  // Backward compatibility: Rick personas without sfxTags configured get the old burp behavior
  // Keep Rick's classic "I-uh-I" stutter as flavor, independent of SFX injection.
  if (!precisionMode && isRick && shouldInject(`${rawInput}:rick-stutter`, 0.18)) {
    output = output.replace(/\bI\b/g, "I-uh-I");
  }

  // New tag-based SFX system (rick legacy now routes here via workingPersonality)
  // If the input (after cue normalization) already contains an explicit SFX marker,
  // honor it (LLM wanted the sound) and do not layer an additional random one on this
  // utterance (prevents nesting like [SFX:[SFX:burp]] which breaks stripping).
  const configuredSfxMode = String(process.env.VOXIS_SFX_ORCHESTRATOR_MODE || "shadow").trim().toLowerCase();
  const requestedSfxMode = ["shadow", "legacy", "contextual"].includes(configuredSfxMode)
    ? configuredSfxMode
    : "shadow";
  const contextualPersonalityIds = new Set(
    String(process.env.VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS || "")
      .split(",")
      .map((value) => Number(value.trim()))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  );
  const personalityId = Number(workingPersonality.id);
  const isContextualPersonality = Number.isSafeInteger(personalityId)
    && contextualPersonalityIds.has(personalityId);
  // Contextual mode is fail-closed: a process-wide mode flag is not enough.
  // Only explicitly allowlisted personality IDs may activate semantic cues.
  const sfxOrchestrationMode = requestedSfxMode === "contextual" && !isContextualPersonality
    ? "shadow"
    : requestedSfxMode;
  const alreadyHasSfxMarker = /\[SFX:[^\]]+\]/i.test(output);
  const sfxOrchestration = evaluateSfxCue({
    text: input,
    personality: workingPersonality,
    mood,
    recentSfxTags: options?.recentSfxTags || [],
  });
  let contextualApplied = false;
  let sfxInjection;
  if (alreadyHasSfxMarker) {
    sfxInjection = { text: output, sfxEvents: markerEvents(output) };
  } else if (sfxOrchestrationMode === "contextual" && !precisionMode) {
    const contextual = injectContextualSfxMarker(output, sfxOrchestration.selected);
    contextualApplied = contextual.applied;
    output = contextual.text;
    sfxInjection = { text: output, sfxEvents: contextualApplied ? markerEvents(output) : [] };
  } else {
    sfxInjection = injectSfxMarkers(output, workingPersonality, rawInput, precisionMode);
  }
  output = sfxInjection.text;
  const sfxEvents = sfxInjection.sfxEvents;

  // Pause tokens are control metadata, never dialogue. Accept both <pause=0> and <pause=0.4s>.
  output = output.replace(/<pause\s*=\s*\d+(?:\.\d+)?s?\s*>/gi, "");
  output = stripSpeechMarkup(output);

  output = output
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/\.{4,}/g, "...")
    .replace(/!{2,}/g, "!")
    .trim();

  // Sanitize: prevent nested or duplicate SFX markers (from cue normalize + spontaneous inject)
  output = output.replace(/\[(?:SFX:)?\[SFX:([a-zA-Z0-9_-]+)\]\s*\]/gi, "[SFX:$1]");
  output = output.replace(/\[SFX:([a-zA-Z0-9_-]+)\]\s*\[SFX:\1\]/gi, "[SFX:$1]");

  const emotion = detectEmotionLabel({ mood, signals });

  const expressive = precisionMode
    ? { text: null, style: ["neutral"], intensity: 0 }
    : {
        text: buildExpressiveText(output, emotion, signals, mood),
        style: inferExpressiveStyle(emotion, signals),
        intensity: calculateExpressiveIntensity(mood, signals),
      };

  const events = buildPersonalityEvents({
    injectedPhrase,
    appendInjectedPhrase,
    channel,
    emotion,
    signals,
  });

  return {
    speech: output,
    emotion,
    expressive,
    events,
    overlays: [],
    sfx: sfxEvents,
    sfxOrchestration: {
      ...sfxOrchestration,
      mode: sfxOrchestrationMode,
      applied: contextualApplied,
    },
    gestures: [],
    injectedPhrase,
    tts: {
      enabled: true,
      priority: String(options?.priority || "normal"),
      channel,
      engine: ttsEngine,
    },
  };
}

export function stylizeSpeech(rawText, personality = {}, moodOverride = null, options = {}) {
  return buildSpeechPacket(rawText, personality, moodOverride, options).speech;
}