import { isValidSfxTag, normalizeSfxTag } from "./sfxCacheService.js";

const SFX_INTENTS = [
  { tag: "low_sultry_laugh", patterns: [/sultry laugh/, /seductive laugh/, /low .*laugh/, /breathy .*laugh/] },
  { tag: "maniacal_laugh", patterns: [/maniacal laugh/, /unhinged laugh/, /mad laugh/] },
  { tag: "evil_chuckle", patterns: [/evil chuckle/, /sinister chuckle/, /villain(?:ous)? laugh/, /wicked laugh/] },
  { tag: "cackle", patterns: [/cackle/, /witch laugh/] },
  { tag: "giggle", patterns: [/giggl(?:e|es|ing)/, /playful laugh/, /light laugh/] },
  { tag: "chuckle", patterns: [/chuckl(?:e|es|ing)/, /dry laugh/, /quiet laugh/] },
  { tag: "burp", patterns: [/\bburp(?:s|ing)?\b/, /\bbelch(?:es|ing)?\b/] },
  { tag: "sigh", patterns: [/sigh(?:s|ing)?/, /heavy exhale/] },
  { tag: "gasp", patterns: [/gasp(?:s|ing)?/, /sharp inhale/] },
  { tag: "snort", patterns: [/snort(?:s|ing)?/] },
  { tag: "cough", patterns: [/cough(?:s|ing)?/, /clears? (?:their )?throat/] },
  { tag: "yawn", patterns: [/yawn(?:s|ing)?/] },
  { tag: "growl", patterns: [/growl(?:s|ing)?/] },
  { tag: "grunt", patterns: [/grunt(?:s|ing)?/] },
];

function uniqueTags(tags) {
  return Array.from(new Set((Array.isArray(tags) ? tags : [])
    .map(normalizeSfxTag)
    .filter((tag) => tag && isValidSfxTag(tag)))).slice(0, 8);
}

export function inferPersonaSfxProfile({
  description = "",
  traits = [],
  quirks = [],
  speechStyle = "",
  behaviorRules = [],
  vocalMannerisms = {},
} = {}) {
  const supplied = uniqueTags(vocalMannerisms?.sfxTags);
  const source = [description, speechStyle, ...traits, ...quirks, ...behaviorRules]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const inferred = SFX_INTENTS
    .filter((intent) => intent.patterns.some((pattern) => pattern.test(source)))
    .map((intent) => intent.tag);
  const sfxTags = uniqueTags([...supplied, ...inferred]);

  return {
    ...vocalMannerisms,
    items: Array.isArray(vocalMannerisms?.items) ? vocalMannerisms.items : [],
    sfxTags,
    // Auto-discovered sounds are contextual: the model emits a marker when
    // the behavior is relevant; the director must not inject them randomly.
    sfxMode: vocalMannerisms?.sfxMode === "random" ? "random" : "contextual",
    sfxFrequency: Number.isFinite(Number(vocalMannerisms?.sfxFrequency))
      ? Math.max(0, Math.min(1, Number(vocalMannerisms.sfxFrequency)))
      : 0.25,
    sfxPlacement: ["start", "end", "random", "throughout"].includes(vocalMannerisms?.sfxPlacement)
      ? vocalMannerisms.sfxPlacement
      : "random",
  };
}
