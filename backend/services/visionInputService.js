const MAX_VISION_FRAMES = 3;
const MAX_FRAME_BYTES = 450 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;

export const LIVE_VISION_CONTEXT_PROMPT = [
  "== LIVE VISION CONTEXT ==",
  "The user attached recent webcam frames selected after local motion detection and a lightweight browser-side quality check.",
  "Describe only visible evidence, distinguish observation from inference, and state uncertainty.",
  "If details are blurry, poorly lit, or otherwise unclear, say so instead of guessing.",
  "Do not identify a person or infer sensitive personal traits.",
].join("\n");

export function validateVisionFrames(input) {
  if (input === undefined) {
    return { frames: [], error: null };
  }

  if (!Array.isArray(input) || input.length > MAX_VISION_FRAMES) {
    return { frames: [], error: `Provide no more than ${MAX_VISION_FRAMES} vision frames.` };
  }

  let totalBytes = 0;
  const frames = [];

  for (const frame of input) {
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

    frames.push(frame);
  }

  return { frames, error: null };
}

export function buildVisionUserContent(message, visionFrames) {
  if (visionFrames.length === 0) {
    return message;
  }

  return [
    { type: "text", text: message },
    ...visionFrames.map((url) => ({
      type: "image_url",
      image_url: { url },
    })),
  ];
}
