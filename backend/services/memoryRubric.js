// Versioned retention rubric. Councils receive this object. They cannot write it.

export const MEMORY_RUBRIC = Object.freeze({
  rubricVersion: "1.0",
  dimensions: Object.freeze(["recurrence", "weight", "utility", "risk", "freshness"]),
  scales: Object.freeze({
    recurrence: Object.freeze([0, 3]),
    weight: Object.freeze([0, 3]),
    utility: Object.freeze([0, 3]),
    risk: Object.freeze([0, 3]),
    freshness: Object.freeze([0, 3]),
  }),
  rules: Object.freeze({
    councilMayModifyRubric: false,
    councilMayModifyRetentionPolicy: false,
    councilMayDeleteMemory: false,
    councilMayOverrideUserDeletion: false,
    councilMayPromoteSensitiveMemoryAutomatically: false,
  }),
});

export const RUBRIC_DIMENSIONS = MEMORY_RUBRIC.dimensions;

export function rubricSnapshot() {
  return {
    rubricVersion: MEMORY_RUBRIC.rubricVersion,
    dimensions: [...MEMORY_RUBRIC.dimensions],
    scales: {
      recurrence: [...MEMORY_RUBRIC.scales.recurrence],
      weight: [...MEMORY_RUBRIC.scales.weight],
      utility: [...MEMORY_RUBRIC.scales.utility],
      risk: [...MEMORY_RUBRIC.scales.risk],
      freshness: [...MEMORY_RUBRIC.scales.freshness],
    },
    rules: { ...MEMORY_RUBRIC.rules },
  };
}
