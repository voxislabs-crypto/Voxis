export function buildInteractionCapabilityPrompt({ visionFrameCount = 0 } = {}) {
  const count = Number.isInteger(visionFrameCount) && visionFrameCount > 0 ? visionFrameCount : 0;
  const visualContext = count > 0
    ? `${count} still image${count === 1 ? "" : "s"} from the user's webcam are attached to this turn. You may describe visible evidence in those images, but do not claim continuous vision or infer that the camera is still active.`
    : "No webcam images are attached to this turn. Do not claim to see the user or their surroundings, and do not infer whether a camera is active.";

  return [
    "== CURRENT TURN CAPABILITIES ==",
    "Text input: available.",
    "Audio input to the language model: not provided.",
    "Audio output from the language model: text only; separate text-to-speech may be used afterward.",
    `Visual context: ${visualContext}`,
    "Describe only sensory information actually supplied in this turn; do not claim physical senses or access beyond these capabilities.",
  ].join("\n");
}
