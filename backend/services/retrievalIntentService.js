const VISUAL_MEMORY_QUERY_PATTERNS = [
  /\b(?:photo|picture|image|screenshot|frame|camera|webcam|video)\b/i,
  /\b(?:wear(?:ing)?|dress(?:ed)?|outfit|hold(?:ing)?|carry(?:ing)?|look(?:s|ed)? like|appearance)\b/i,
  /\b(?:color|colour|show(?:ed|ing)? you)\b/i,
  /\b(?:what|who|where|which|color|colour|see|saw|visible|show(?:ed|ing)? you)\b.{0,80}\b(?:me|my|in|on|behind|around|that|there|it|this)\b/i,
  /\b(?:what was|what is|what did you see|what did i show|what was i doing)\b/i,
];

const LONG_TERM_MEMORY_QUERY_PATTERNS = [
  /\b(?:remember|recall|previous|earlier|last time|before|we discussed|we talked|you told me|i told you|what did we decide|where were we|pick up where|continue (?:the|our|my))\b/i,
  /\b(?:what do you know about me|what have i told you|what do you remember about me|my history|my background|my preferences)\b/i,
  /\b(?:my|our)\s+(?:project|plan|goal|preference|routine|setup|system|code|design|decision|workflow|architecture|configuration|business|research|strategy)\b/i,
  /\b(?:i (?:like|prefer|usually|always|never|used to|work on|am building|am working on|have been working on)|call me|my name is)\b/i,
  /\b(?:continue|resume|pick up|revisit|return to)\b.{0,60}\b(?:project|plan|conversation|work|code|system|discussion|task)\b/i,
];

export function shouldRetrieveVisualMemory(query, { hasVisionFrames = false } = {}) {
  if (hasVisionFrames) return true;
  const text = String(query || "").trim();
  return Boolean(text) && VISUAL_MEMORY_QUERY_PATTERNS.some((pattern) => pattern.test(text));
}

export function shouldRetrieveLongTermMemory(query) {
  const text = String(query || "").trim();
  return Boolean(text) && LONG_TERM_MEMORY_QUERY_PATTERNS.some((pattern) => pattern.test(text));
}
