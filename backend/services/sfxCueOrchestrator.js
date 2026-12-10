import { isValidSfxTag, normalizeSfxTag } from "./sfxCacheService.js";

const CUE_RULES = [
  {
    tag: "low_sultry_laugh",
    groups: [
      /\b(?:teas(?:e|ing)|tempt(?:ing)?|flirt(?:ing)?|seduc(?:e|ing|tive)|mischievous)\b/i,
      /\b(?:darling|sweetheart|oh you|you wish|is that so|interesting)\b/i,
      /\b(?:amused|playful|smirk(?:s|ing)?|wicked grin)\b/i,
    ],
    persona: /\b(?:sultry|seductive|flirtatious|teasing)\b/i,
  },
  {
    tag: "maniacal_laugh",
    groups: [
      /\b(?:madness|insanity|chaos|unhinged|deranged)\b/i,
      /\b(?:master plan|beautiful disaster|utter destruction|take over)\b/i,
      /\b(?:mad|maniacal|unhinged|deranged)\b/i,
    ],
    persona: /\b(?:chaotic|maniacal|unhinged|villain)\b/i,
  },
  {
    tag: "evil_chuckle",
    groups: [
      /\b(?:villain|sinister|wicked|menacing|devious)\b/i,
      /\b(?:you cannot stop me|just as planned|you have no idea)\b/i,
      /\b(?:scheme|plot|revenge|foiled)\b/i,
    ],
    persona: /\b(?:villain|dramatic|menacing|sinister)\b/i,
  },
  {
    tag: "cackle",
    groups: [
      /\b(?:witch|sorcery|spell|cursed|bewitched)\b/i,
      /\b(?:delightful chaos|excellent misfortune|at long last)\b/i,
      /\b(?:cackling|howling with laughter)\b/i,
    ],
    persona: /\b(?:theatrical|witch|chaotic)\b/i,
  },
  {
    tag: "giggle",
    groups: [
      /\b(?:adorable|silly|cute|goofy|playful)\b/i,
      /\b(?:that is funny|that's funny|made me laugh|you crack me up)\b/i,
      /\b(?:teehee|giggl(?:e|ing))\b/i,
    ],
    persona: /\b(?:playful|bubbly|youthful|mischievous)\b/i,
  },
  {
    tag: "chuckle",
    groups: [
      /\b(?:funny|hilarious|witty|ironic|ridiculous)\b/i,
      /\b(?:good one|fair enough|nice try|well played)\b/i,
      /\b(?:amused|dry humor|deadpan)\b/i,
    ],
    persona: /\b(?:witty|dry wit|sarcastic|humorous)\b/i,
  },
  {
    tag: "burp",
    groups: [
      /\b(?:drunk|intoxicated|buzzed|sloshed|beer|whiskey|vodka)\b/i,
      /\b(?:chugging|drinking heavily|alcohol.fueled|too much to drink)\b/i,
      /\b(?:hiccup|stomach.full|belch)\b/i,
    ],
    persona: /\b(?:rick|drunk|boozy|alcohol)\b/i,
  },
  {
    tag: "sigh",
    groups: [
      /\b(?:disappointed|frustrated|exhausted|relieved|weary)\b/i,
      /\b(?:what a mess|here we go again|at least that's over)\b/i,
      /\b(?:unfortunately|sadly|finally|thank goodness)\b/i,
    ],
    persona: /\b(?:gentle|measured|empathetic|calm)\b/i,
  },
  {
    tag: "gasp",
    groups: [
      /\b(?:shocking|astonishing|unbelievable|unexpected|surprised)\b/i,
      /\b(?:oh my|no way|you are kidding|you're kidding|I did not expect)\b/i,
      /\b(?:revealed|revelation|suddenly|out of nowhere)\b/i,
    ],
    persona: /\b(?:expressive|dramatic|reactive)\b/i,
  },
  {
    tag: "snort",
    groups: [
      /\b(?:ridiculous|absurd|nonsense|pathetic)\b/i,
      /\b(?:as if|yeah right|sure you did|not a chance)\b/i,
      /\b(?:mocking|derisive|contempt)\b/i,
    ],
    persona: /\b(?:sarcastic|snarky|irreverent|cynical)\b/i,
  },
  {
    tag: "yawn",
    groups: [
      /\b(?:sleepy|tired|exhausted|boring|bored)\b/i,
      /\b(?:long day|can't keep my eyes open|need some sleep)\b/i,
      /\b(?:tedious|monotonous|same old)\b/i,
    ],
    persona: /\b(?:laid.back|relaxed|lethargic|low.energy)\b/i,
  },
  {
    tag: "growl",
    groups: [
      /\b(?:threat|threaten|warning|back off|stay away)\b/i,
      /\b(?:furious|enraged|hostile|vengeance)\b/i,
      /\b(?:do not test me|don't test me|you will regret)\b/i,
    ],
    persona: /\b(?:intimidating|aggressive|protective|feral)\b/i,
  },
  {
    tag: "grunt",
    groups: [
      /\b(?:lift|lifting|push|pushing|drag|dragging|heave)\b/i,
      /\b(?:that was heavy|one more rep|almost there)\b/i,
      /\b(?:strain|straining|effort|exertion)\b/i,
    ],
    persona: /\b(?:physical|gruff|athletic|forceful)\b/i,
  },
];

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function splitSentences(text) {
  const source = String(text || "");
  const parts = [];
  const matcher = /[^.!?\n]+[.!?]+[\"')\]]*\s*|[^.!?\n]+$/g;
  let match;
  while ((match = matcher.exec(source)) !== null) {
    const value = match[0].trim();
    if (value) parts.push({ text: value, start: match.index, end: match.index + match[0].length });
  }
  return parts;
}

function personaDescription(personality = {}) {
  return [
    personality.name,
    personality.description,
    personality.speechStyle,
    ...(Array.isArray(personality.traits) ? personality.traits : []),
    ...(Array.isArray(personality.quirks) ? personality.quirks : []),
    ...(Array.isArray(personality.behaviorRules) ? personality.behaviorRules : []),
  ].filter(Boolean).join(" ");
}

/**
 * Pure, deterministic SFX decision pass. It never invents a tag outside the
 * persona allowlist and returns at most one high-confidence candidate.
 */
export function evaluateSfxCue({
  text = "",
  personality = {},
  mood = {},
  recentSfxTags = [],
  threshold = 0.72,
} = {}) {
  const source = String(text || "").trim();
  const allowedTags = Array.from(new Set(
    (Array.isArray(personality?.vocalMannerisms?.sfxTags) ? personality.vocalMannerisms.sfxTags : [])
      .map(normalizeSfxTag)
      .filter((tag) => tag && isValidSfxTag(tag)),
  ));
  const empty = {
    mode: "shadow",
    selected: null,
    candidates: [],
    reason: "no_confident_context",
  };

  if (!source || !allowedTags.length || /\[SFX:[^\]]+\]/i.test(source)) {
    return { ...empty, reason: !source ? "empty_text" : !allowedTags.length ? "no_allowed_tags" : "explicit_cue_present" };
  }

  const sentences = splitSentences(source);
  const personaText = personaDescription(personality);
  const recent = (Array.isArray(recentSfxTags) ? recentSfxTags : []).map(normalizeSfxTag);
  const arousal = Number(mood?.arousal);
  const valence = Number(mood?.valence);
  const candidates = [];

  for (const rule of CUE_RULES) {
    if (!allowedTags.includes(rule.tag)) continue;
    const matching = sentences
      .map((sentence) => ({
        ...sentence,
        evidence: rule.groups.reduce((count, pattern) => count + (pattern.test(sentence.text) ? 1 : 0), 0),
      }))
      .filter((sentence) => sentence.evidence > 0)
      .sort((a, b) => b.evidence - a.evidence || a.start - b.start)[0];

    if (!matching) continue;

    const personaFit = rule.persona.test(personaText);
    const moodFit = (
      (rule.tag === "giggle" || rule.tag.includes("laugh") || rule.tag === "cackle") && Number.isFinite(arousal) && arousal >= 0.45
    ) || (rule.tag === "sigh" && Number.isFinite(valence) && valence <= -0.25);
    const cooldownPenalty = recent[0] === rule.tag ? 0.28 : recent.includes(rule.tag) ? 0.16 : 0;
    const evidenceScore = Math.min(0.54, matching.evidence * 0.19);
    const score = clamp(0.24 + evidenceScore + (personaFit ? 0.10 : 0) + (moodFit ? 0.08 : 0) - cooldownPenalty);
    const sentenceEnd = matching.end;
    const progress = clamp(sentenceEnd / Math.max(1, source.length), 0.02, 0.98);

    candidates.push({
      tag: rule.tag,
      score: Number(score.toFixed(3)),
      evidenceCount: matching.evidence,
      personaFit,
      moodFit,
      cooldownPenalty,
      sentenceIndex: sentences.findIndex((sentence) => sentence.start === matching.start),
      position: "sentence_end",
      progress: Number(progress.toFixed(3)),
      sentence: matching.text,
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.tag.localeCompare(b.tag));
  const selected = candidates[0] && candidates[0].score >= clamp(threshold, 0.5, 0.95)
    ? candidates[0]
    : null;

  return {
    mode: "shadow",
    selected,
    candidates: candidates.slice(0, 5),
    reason: selected ? "high_confidence_context" : candidates.length ? "below_confidence_threshold" : "no_semantic_match",
  };
}

export default { evaluateSfxCue };
