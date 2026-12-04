const VISUAL_MEMORY_QUERY_PATTERNS = [
  /\b(?:photo|picture|image|screenshot|frame|camera|webcam|video)\b/i,
  /\b(?:wear(?:ing)?|dress(?:ed)?|outfit|hold(?:ing)?|carry(?:ing)?|look(?:s|ed)? like|appearance)\b/i,
  /\b(?:color|colour|show(?:ed|ing)? you)\b/i,
  /\b(?:what|who|where|which|color|colour|see|saw|visible|show(?:ed|ing)? you)\b.{0,80}\b(?:me|my|in|on|behind|around|that|there|it|this)\b/i,
  /\b(?:what was|what is|what did you see|what did i show|what was i doing)\b/i,
];

export function shouldRetrieveVisualMemory(query, { hasVisionFrames = false } = {}) {
  if (hasVisionFrames) return true;
  const text = String(query || "").trim();
  return Boolean(text) && VISUAL_MEMORY_QUERY_PATTERNS.some((pattern) => pattern.test(text));
}
