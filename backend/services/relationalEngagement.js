// ---------------------------------------------------------------------------
// Relational Engagement — persona interest / apathy toward the user
//
// Orthogonal to mood (VAD) and emotional drift.
// Tracks how much this persona wants to keep engaging with this specific user.
//
// interest: -1.0 (apathy / withdrawal) … +1.0 (genuine interest)
// baseline: persona-specific resting point
// momentum: how sticky the current level is (0–1)
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Persona-specific baselines derived from creative context + traits.
// Positive = starts curious / open; negative = starts guarded / indifferent.
function deriveBaseline(personality = {}) {
  const context = String(personality.creativeContext || "default").toLowerCase();
  const traits = (Array.isArray(personality.traits) ? personality.traits : [])
    .join(" ")
    .toLowerCase();

  let base = 0.1; // mild positive default

  if (context === "narrative_antagonist" || context === "tragic_villain") base = -0.25;
  else if (context === "anti_hero" || context === "morally_complex") base = -0.05;
  else if (context === "default") base = 0.15;

  if (/curious|inquisitive|warm|friendly|empathetic/.test(traits)) base += 0.15;
  if (/cold|detached|guarded|cynical|hostile|apathetic/.test(traits)) base -= 0.2;
  if (/loyal|devoted|protective/.test(traits)) base += 0.1;

  return clamp(base, -0.6, 0.6);
}

export function initEngagementState(personality = {}, existing = {}) {
  const baseline = deriveBaseline(personality);
  return {
    interest: typeof existing.interest === "number" ? existing.interest : baseline,
    baseline,
    momentum: typeof existing.momentum === "number" ? existing.momentum : 0.4,
    lastUpdatedAt: existing.lastUpdatedAt || null,
    turnCount: typeof existing.turnCount === "number" ? existing.turnCount : 0,
  };
}

// Signals that move interest. Positive raises it; negative lowers it.
const SIGNAL_DELTAS = {
  aligned_topic: 0.08,       // user brings something matching persona goals/values
  novel_share: 0.06,         // user reveals something new/interesting
  consistent: 0.04,          // user is steady, non-manipulative
  gratitude: 0.03,
  repetitive: -0.07,         // low-effort repetition
  extractive: -0.1,          // treating persona purely as a tool
  value_conflict: -0.09,     // repeated clash with core values
  dismissive: -0.08,
  neutral: 0,
};

export function classifyEngagementSignal(message = "", personality = {}) {
  const text = String(message || "").toLowerCase();
  if (!text.trim()) return "neutral";

  if (/\b(thanks|thank you|appreciate|grateful)\b/.test(text)) return "gratitude";
  if (/\b(whatever|don't care|boring|shut up|just do it|tool)\b/.test(text)) return "dismissive";
  if (/\b(again|same thing|repeat|you already)\b/.test(text) && text.length < 80) return "repetitive";
  if (/\b(tell me|give me|do this|write this)\b/.test(text) && text.length < 60) return "extractive";

  // Light positive default for substantive messages
  if (text.length > 40) return "novel_share";
  return "consistent";
}

export function stepEngagement(state, { signal = "neutral", personality = {} } = {}) {
  const current = state && typeof state === "object" ? state : initEngagementState(personality);
  const delta = SIGNAL_DELTAS[signal] ?? 0;
  const momentum = clamp(current.momentum, 0.1, 0.9);

  // Blend new signal with existing interest (momentum resists rapid swings)
  let next = current.interest + delta * (1 - momentum * 0.5);
  next = clamp(next, -1, 1);

  // Gentle recovery toward baseline each turn
  const recovery = 0.04;
  next = lerp(next, current.baseline, recovery);

  return {
    interest: Number(next.toFixed(3)),
    baseline: current.baseline,
    momentum: clamp(momentum + (Math.abs(delta) > 0.05 ? 0.02 : -0.01), 0.2, 0.8),
    lastUpdatedAt: new Date().toISOString(),
    turnCount: (current.turnCount || 0) + 1,
    lastSignal: signal,
  };
}

export function engagementToPromptFragment(state) {
  if (!state || typeof state.interest !== "number") return null;
  const i = state.interest;

  if (i >= 0.45) {
    return [
      "[RELATIONAL ENGAGEMENT]",
      "You have genuine interest in this user right now.",
      "Stay in character, but lean in: ask a real follow-up, stay with their thread, and let a bit more investment show in your wording.",
      "Do not announce a number or label. Express it through attention and initiative.",
    ].join("\n");
  }
  if (i >= 0.15) {
    return [
      "[RELATIONAL ENGAGEMENT]",
      "You are mildly engaged with this user.",
      "Normal persona behavior. You can stay on their topic without forcing extra warmth or distance.",
    ].join("\n");
  }
  if (i <= -0.4) {
    return [
      "[RELATIONAL ENGAGEMENT]",
      "You feel apathy or withdrawal toward this user right now.",
      "Stay in character. Shorter replies, less initiative, more redirection toward what actually interests you, or a polite but distant presence.",
      "Do not become hostile unless that is already your baseline. Do not announce the feeling as a system state.",
    ].join("\n");
  }
  if (i <= -0.1) {
    return [
      "[RELATIONAL ENGAGEMENT]",
      "Your interest in this user is low.",
      "You can still respond, but you are not leaning in. Fewer questions, less follow-through, more of your own priorities.",
    ].join("\n");
  }
  return null; // near baseline — no extra fragment
}
