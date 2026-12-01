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
