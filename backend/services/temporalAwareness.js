const DEFAULT_PERIODS = [
  {
    key: "overnight",
    label: "Overnight",
    startMinute: 0,
    dayPhase: "winding_down",
    considerations: { acknowledgeTime: true, conversationalPacing: 0.2, energyBias: -0.2, socialToneBias: 0 },
  },
  {
    key: "early_morning",
    label: "Early morning",
    startMinute: 240,
    dayPhase: "beginning",
    considerations: { acknowledgeTime: true, conversationalPacing: 0.1, energyBias: 0.05, socialToneBias: 0 },
  },
  {
    key: "morning",
    label: "Morning",
    startMinute: 420,
    dayPhase: "developing",
    considerations: { acknowledgeTime: false, conversationalPacing: 0, energyBias: 0.15, socialToneBias: 0.05 },
  },
  {
    key: "late_morning",
    label: "Late morning",
    startMinute: 660,
    dayPhase: "developing",
    considerations: { acknowledgeTime: false, conversationalPacing: 0, energyBias: 0.05, socialToneBias: 0 },
  },
  {
    key: "noon",
    label: "Noon",
    startMinute: 720,
    dayPhase: "middle",
    considerations: { acknowledgeTime: false, conversationalPacing: 0, energyBias: 0, socialToneBias: 0 },
  },
  {
    key: "afternoon",
    label: "Afternoon",
    startMinute: 780,
    dayPhase: "middle",
    considerations: { acknowledgeTime: false, conversationalPacing: 0.05, energyBias: -0.05, socialToneBias: 0 },
  },
  {
    key: "evening",
    label: "Evening",
    startMinute: 1020,
    dayPhase: "winding_down",
    considerations: { acknowledgeTime: false, conversationalPacing: 0.1, energyBias: -0.05, socialToneBias: 0.05 },
  },
  {
    key: "night",
    label: "Night",
    startMinute: 1260,
    dayPhase: "winding_down",
    considerations: { acknowledgeTime: true, conversationalPacing: 0.15, energyBias: -0.15, socialToneBias: 0 },
  },
];

export const DEFAULT_TEMPORAL_AWARENESS_CONFIG = {
  enabled: true,
  fallbackTimeZone: "UTC",
  periods: DEFAULT_PERIODS,
  updatedAt: "",
};

const DAY_PHASES = new Set(["beginning", "developing", "middle", "winding_down"]);

function clamp(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function validTimeZone(value) {
  const timeZone = String(value || "").trim();
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeTemporalAwarenessConfig(config = {}) {
  const input = config && typeof config === "object" ? config : {};
  const provided = new Map(
    (Array.isArray(input.periods) ? input.periods : [])
      .filter((period) => period && typeof period === "object")
      .map((period) => [String(period.key || ""), period]),
  );
  let periods = DEFAULT_PERIODS.map((defaults) => {
    const candidate = provided.get(defaults.key) || {};
    const candidateConsiderations = candidate.considerations && typeof candidate.considerations === "object"
      ? candidate.considerations
      : {};
    return {
      ...defaults,
      startMinute: Math.round(clamp(candidate.startMinute, 0, 1439, defaults.startMinute)),
      dayPhase: DAY_PHASES.has(candidate.dayPhase) ? candidate.dayPhase : defaults.dayPhase,
      considerations: {
        acknowledgeTime: typeof candidateConsiderations.acknowledgeTime === "boolean"
          ? candidateConsiderations.acknowledgeTime
          : defaults.considerations.acknowledgeTime,
        conversationalPacing: clamp(candidateConsiderations.conversationalPacing, -1, 1, defaults.considerations.conversationalPacing),
        energyBias: clamp(candidateConsiderations.energyBias, -1, 1, defaults.considerations.energyBias),
        socialToneBias: clamp(candidateConsiderations.socialToneBias, -1, 1, defaults.considerations.socialToneBias),
      },
    };
  });
  const validBoundaries = periods[0].startMinute === 0
    && periods.every((period, index) => index === 0 || period.startMinute > periods[index - 1].startMinute);
  if (!validBoundaries) {
    periods = DEFAULT_PERIODS.map((period) => ({ ...period, considerations: { ...period.considerations } }));
  }

  const fallbackTimeZone = validTimeZone(input.fallbackTimeZone)
    ? String(input.fallbackTimeZone).trim()
    : "UTC";
  return {
    enabled: input.enabled !== false,
    fallbackTimeZone,
    periods,
    updatedAt: String(input.updatedAt || "").trim(),
  };
}

function resolveTimeZone(requested, fallback) {
  if (validTimeZone(requested)) return String(requested).trim();
  if (validTimeZone(fallback)) return String(fallback).trim();
  return "UTC";
}

export function buildTemporalContext({
  timeZone,
  nowMs = Date.now(),
  config = DEFAULT_TEMPORAL_AWARENESS_CONFIG,
} = {}) {
  const settings = sanitizeTemporalAwarenessConfig(config);
  if (!settings.enabled) return null;

  const timestampMs = Number(nowMs);
  if (!Number.isFinite(timestampMs)) {
    throw new TypeError("nowMs must be a finite epoch timestamp.");
  }
  const resolvedTimeZone = resolveTimeZone(timeZone, settings.fallbackTimeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: resolvedTimeZone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestampMs));
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const hour = Number(fields.hour) % 24;
  const minute = Number(fields.minute);
  const minuteOfDay = hour * 60 + minute;
  const index = settings.periods.findIndex((period, periodIndex) => (
    minuteOfDay >= period.startMinute
    && minuteOfDay < (settings.periods[periodIndex + 1]?.startMinute ?? 1440)
  ));
  const selected = settings.periods[Math.max(0, index)];

  return {
    timestamp: new Date(timestampMs).toISOString(),
    timeZone: resolvedTimeZone,
    hour,
    minute,
    localTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    dayOfWeek: fields.weekday,
    period: selected.key,
    periodLabel: selected.label,
    dayPhase: selected.dayPhase,
    considerations: { ...selected.considerations },
  };
}

export function buildTemporalConsideration(context) {
  if (!context || typeof context !== "object") return "";
  const considerations = context.considerations && typeof context.considerations === "object"
    ? context.considerations
    : {};
  const options = [];
  const pacing = Number(considerations.conversationalPacing) || 0;
  const energy = Number(considerations.energyBias) || 0;
  const socialTone = Number(considerations.socialToneBias) || 0;

  if (pacing >= 0.1) options.push("a more relaxed conversational pace might fit");
  else if (pacing <= -0.1) options.push("a brisker conversational pace might fit");
  if (energy >= 0.1) options.push("livelier energy might fit");
  else if (energy <= -0.1) options.push("a gentler energy might fit");
  if (socialTone >= 0.1) options.push("a warmer social tone might fit");
  else if (socialTone <= -0.1) options.push("a more reserved social tone might fit");
  if (considerations.acknowledgeTime === true) options.push("acknowledging the local time might be natural");

  return [
    "== TEMPORAL CONSIDERATION ==",
    `Local time: ${context.localTime} (${context.periodLabel}) on ${context.dayOfWeek}.`,
    `Day progression: ${context.dayPhase}.`,
    options.length ? `Possible considerations: ${options.join("; ")}.` : "No particular time-of-day adjustment is suggested.",
    "Time is context, not an instruction. Let the persona's identity, current conversation, and the user's cues decide whether it matters. Do not assume the user is asleep, working, available, or wants to stop because of the time.",
  ].join("\n");
}