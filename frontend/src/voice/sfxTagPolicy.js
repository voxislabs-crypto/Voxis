// Temporary global kill switch for SFX playback. Set false to restore effects.
export const SFX_TEMPORARILY_DISABLED = true;

const BURP_VARIANTS = new Set(["braap", "urrrp", "long_burp"]);

export function getPersonaSfxTags(personality) {
  const configured = Array.isArray(personality?.vocalMannerisms?.sfxTags)
    ? personality.vocalMannerisms.sfxTags.map((tag) => String(tag || "").trim().toLowerCase()).filter(Boolean)
    : [];
  if (configured.length > 0) return [...new Set(configured)];
  return String(personality?.name || "").toLowerCase().includes("rick") ? ["burp"] : [];
}

export function isPersonaSfxAllowed(tag, allowedTags = []) {
  const normalized = String(tag || "").trim().toLowerCase();
  const allowed = new Set((Array.isArray(allowedTags) ? allowedTags : [])
    .map((item) => String(item || "").trim().toLowerCase())
    .filter(Boolean));
  return allowed.has(normalized) || (allowed.has("burp") && BURP_VARIANTS.has(normalized));
}