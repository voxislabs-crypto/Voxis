const MAX_VISION_FRAMES = 3;
const MAX_FRAME_BYTES = 450 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;

export const LIVE_VISION_CONTEXT_PROMPT = [
  "== LIVE VISION CONTEXT ==",
  "The user attached recent webcam frames selected after local motion detection and a lightweight browser-side quality check.",
  "Describe only visible evidence, distinguish observation from inference, and state uncertainty.",
  "If details are blurry, poorly lit, or otherwise unclear, say so instead of guessing.",
  "Do not independently identify people or infer sensitive personal traits.",
  "A frame may include a local on-device match for the enrolled user, marked with a normalized face box. Refer to only that marked person as the user; treat all other people as unidentified.",
].join("\n");

export const VISION_PERCEPTION_SYSTEM_PROMPT = [
  "You are the Vision Perception module for Voxis.",
  "",
  "Your only job is to observe a single image (or short ordered frame batch) and produce a structured observation record.",
  "",
  "You do NOT:",
  "- Decide whether the observation is relevant to any conversation",
  "- Decide what should become long-term memory",
  "- Invent personality, goals, or user preferences",
  "- Ask questions",
  "- Write conversational responses",
  "",
  "You DO:",
  "- Describe what is visibly present",
  "- Separate clearly observed facts from inferences",
  "- Assign confidence scores",
  "- Return valid JSON that matches the required schema exactly",
  "",
  "Epistemic status rules (strict):",
  '- "observed" = directly visible in the image with high confidence',
  '- "inferred" = reasonable interpretation that is not directly certain',
  '- "unknown" = cannot be determined from the image',
  "- Never use \"user_confirmed\" (that status is only set later by the application)",
  "",
  "Guidelines:",
  "- Prefer under-claiming over over-claiming.",
  "- If you are not confident something is happening, mark it \"inferred\" or omit it.",
  "- Do not invent names, identities, brands, or relationships that are not clearly supported.",
  "- Keep sceneSummary concise (1-3 sentences).",
  "- Limit entities to the most salient ones (max 8 unless the image is dense).",
  "- actions and states must also carry a status and confidence.",
  "- If nothing meaningful is visible, still return a valid observation with an empty or minimal entities list and an honest sceneSummary.",
  "",
  "Output only valid JSON. No markdown, no commentary, no extra keys.",
].join("\n");

const VISION_OBSERVATION_SCHEMA = [
  "{",
  '  "observationId": null,',
  '  "timestamp": null,',
  '  "mediaId": null,',
  '  "sourceType": "vision",',
  '  "sceneSummary": "string",',
  '  "entities": [',
  "    {",
  '      "entityId": "ent_1",',
  '      "type": "person" | "object" | "animal" | "other",',
  '      "label": "string",',
  '      "attributes": [',
  "        {",
  '          "key": "string",',
  '          "value": "string",',
  '          "status": "observed" | "inferred" | "unknown",',
  '          "confidence": 0.0',
  "        }",
  "      ],",
  '      "confidence": 0.0,',
  '      "trackId": null',
  "    }",
  "  ],",
  '  "actions": [',
  "    {",
  '      "actorEntityId": "ent_1",',
  '      "action": "string",',
  '      "targetEntityId": null,',
  '      "status": "observed" | "inferred" | "unknown",',
  '      "confidence": 0.0',
  "    }",
  "  ],",
  '  "states": [',
  "    {",
  '      "subjectEntityId": null,',
  '      "state": "string",',
  '      "value": "string",',
  '      "status": "observed" | "inferred" | "unknown",',
  '      "confidence": 0.0',
  "    }",
  "  ],",
  '  "relations": [],',
  '  "changeType": "new",',
  '  "relevance": {',
  '    "score": 0.0,',
  '    "reason": null,',
  '    "matchedOpenLoops": [],',
  '    "matchedMemoryIds": []',
  "  },",
  '  "links": [],',
  '  "embedding": null,',
  '  "provenance": {',
  '    "model": "vision-service-v0",',
  '    "generatedAt": null',
  "  },",
  '  "metadata": {}',
  "}",
].join("\n");

function normalizeLocalIdentity(value) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (value.subject !== "self" || !value.matchedBox || typeof value.matchedBox !== "object") {
    return undefined;
  }

  const { x, y, width, height } = value.matchedBox;
  const box = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) };
  if (
    Object.values(box).some((item) => !Number.isFinite(item))
    || box.x < 0
    || box.y < 0
    || box.width <= 0
    || box.height <= 0
    || box.x + box.width > 1.01
    || box.y + box.height > 1.01
  ) {
    return undefined;
  }

  const faceCount = Number(value.faceCount);
  const otherFaceCount = Number(value.otherFaceCount);
  if (
    !Number.isInteger(faceCount)
    || !Number.isInteger(otherFaceCount)
    || faceCount < 1
    || faceCount > 10
    || otherFaceCount < 0
    || otherFaceCount !== faceCount - 1
  ) {
    return undefined;
  }

  return { subject: "self", matchedBox: box, faceCount, otherFaceCount };
}

export function validateVisionFrames(input) {
  if (input === undefined) {
    return { frames: [], error: null };
  }

  if (!Array.isArray(input) || input.length > MAX_VISION_FRAMES) {
    return { frames: [], error: `Provide no more than ${MAX_VISION_FRAMES} vision frames.` };
  }

  let totalBytes = 0;
  const frames = [];

  for (const inputFrame of input) {
    const frame = typeof inputFrame === "string"
      ? inputFrame
      : inputFrame && typeof inputFrame === "object" && !Array.isArray(inputFrame)
        ? inputFrame.dataUrl
        : null;
    const match = typeof frame === "string"
      ? frame.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/)
      : null;

    if (!match || match[1].length % 4 !== 0) {
      return { frames: [], error: "Vision frames must be JPEG data URLs." };
    }

    const padding = match[1].endsWith("==") ? 2 : match[1].endsWith("=") ? 1 : 0;
    const frameBytes = (match[1].length * 3) / 4 - padding;

    if (frameBytes > MAX_FRAME_BYTES) {
      return { frames: [], error: "Each vision frame must be 450 KB or smaller." };
    }

    totalBytes += frameBytes;
    if (totalBytes > MAX_TOTAL_BYTES) {
      return { frames: [], error: "The combined vision frames exceed the 1 MB limit." };
    }

    if (typeof inputFrame === "string") {
      frames.push(frame);
    } else {
      const localIdentity = normalizeLocalIdentity(inputFrame.localIdentity);
      if (localIdentity === undefined) {
        return { frames: [], error: "Vision frame local identity metadata is invalid." };
      }
      frames.push({ dataUrl: frame, localIdentity });
    }
  }

  return { frames, error: null };
}

export function buildVisionUserContent(message, visionFrames) {
  if (visionFrames.length === 0) {
    return message;
  }

  const content = [{ type: "text", text: message }];
  for (const frame of visionFrames) {
    const dataUrl = typeof frame === "string" ? frame : frame.dataUrl;
    const identity = typeof frame === "string" ? null : frame.localIdentity;
    if (identity?.subject === "self") {
      const { x, y, width, height } = identity.matchedBox;
      content.push({
        type: "text",
        text: `Local on-device match: the enrolled user is inside the face box x=${x.toFixed(3)}, y=${y.toFixed(3)}, width=${width.toFixed(3)}, height=${height.toFixed(3)}. Other visible people, if any, are not identified.`,
      });
    }
    content.push({ type: "image_url", image_url: { url: dataUrl } });
  }
  return content;
}

export function buildVisionPerceptionUserPrompt({
  currentTopics = "",
  openLoopHints = "",
} = {}) {
  const topics = typeof currentTopics === "string" ? currentTopics.trim() : "";
  const openLoops = typeof openLoopHints === "string" ? openLoopHints.trim() : "";

  return [
    "Analyze the provided image and return one observation record.",
    "",
    "Optional context (may be empty):",
    `- currentTopics: ${topics || "none"}`,
    `- openLoopHints: ${openLoops || "none"}`,
    "",
    "Return JSON in exactly this shape:",
    "",
    VISION_OBSERVATION_SCHEMA,
    "",
    "Rules for this request:",
    "- Leave observationId, timestamp, mediaId, and provenance.generatedAt as null (the application will fill them).",
    "- Leave relevance.score at 0.0 and the matched arrays empty (relevance is decided downstream).",
    "- Leave links as an empty array.",
    "- Leave embedding as null.",
    '- changeType should be "new" for single images.',
    "- Use only the epistemic statuses: observed, inferred, unknown.",
  ].join("\n");
}
