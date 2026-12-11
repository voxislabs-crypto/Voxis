import { initEngagementState, classifyEngagementSignal, stepEngagement, engagementToPromptFragment } from "./relationalEngagement.js";
import { assessResidualContinuity, resolveResidualNote } from "./residualContinuity.js";
import { sampleMicroVariation } from "./expressionSampler.js";
import { normalizeSingingProfile, buildSingingInstruction } from "./singingEngine.js";
import { checkSingingTrigger } from "./emotionMemoryDrift.js";
import { moodToPromptFragment } from "./moodEngine.js";

/**
 * Canonical behavioral composition shared by text and voice turns.
 * Channel adapters own delivery; this service owns the ordered persona behavior.
 */
export function buildPersonaTurnComposition({
  personality,
  message,
  mood,
  moodBaseline,
  moodLabel,
  loadedMoodHistory = [],
  perUserMood = null,
  userId = null,
  driftState = {},
  turnIndex = 0,
  isVoxisGuide = false,
  sessionKind,
} = {}) {
  const fragments = {};
  const enabled = !isVoxisGuide && Boolean(personality);

  if (enabled && typeof message === "string") {
    const signal = classifyEngagementSignal(message, personality);
    const engagement = stepEngagement(
      initEngagementState(personality, personality?.relationalEngagement || {}),
      { signal, personality },
    );
    fragments.engagement = engagementToPromptFragment(engagement) || null;
    personality.relationalEngagement = engagement;
  }

  fragments.residual = enabled && perUserMood
    ? resolveResidualNote({
      personalityId: personality.id,
      userId,
      history: loadedMoodHistory,
      baseline: moodBaseline,
      personality,
      turnIndex,
    })
    : null;

  const residualActive = enabled && perUserMood
    ? assessResidualContinuity({
      history: loadedMoodHistory,
      baseline: moodBaseline,
      personality,
    }).active
    : false;

  const variation = enabled
    ? sampleMicroVariation({
      mood,
      residualActive,
      turnIndex,
      sessionKind: sessionKind || (perUserMood ? "signed-in" : "anonymous"),
    })
    : { note: null };
  fragments.microVariation = variation.note || null;

  const singingProfile = normalizeSingingProfile(personality?.singingProfile || {});
  const singingTrigger = checkSingingTrigger(
    driftState || {},
    singingProfile.baseSingingAffinity ?? 0.1,
  );
  fragments.singing = enabled
    ? buildSingingInstruction(singingProfile, String(moodLabel || "calm").toLowerCase(), singingTrigger.shouldSing)
    : null;

  fragments.mood = enabled && mood
    ? (awaitMoodFragment(mood, moodBaseline, personality, message))
    : null;

  const ordered = ["mood", "engagement", "residual", "microVariation", "singing"]
    .map((key) => fragments[key])
    .filter((value) => typeof value === "string" && value.trim());

  return {
    fragments,
    ordered,
    engagement: personality?.relationalEngagement || null,
    residualActive,
    singing: {
      profile: singingProfile,
      trigger: singingTrigger,
      active: Boolean(singingTrigger.shouldSing),
    },
  };
}

function awaitMoodFragment(mood, baseline, personality, message) {
  // Kept local to preserve the exact shared mood renderer and its options.
  return moodToPromptFragment(mood, baseline, undefined, { personality, message });
}
