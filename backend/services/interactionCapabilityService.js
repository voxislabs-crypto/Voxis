export function buildInteractionCapabilityPrompt({
  visionFrameCount = 0,
  webSearch = true,
  localDrive = true,
} = {}) {
  const count = Number.isInteger(visionFrameCount) && visionFrameCount > 0 ? visionFrameCount : 0;
  const visualContext = count > 0
    ? `${count} still image${count === 1 ? "" : "s"} from the user's webcam are attached to this turn. You may describe visible evidence in those images, but do not claim continuous vision or infer that the camera is still active.`
    : "No webcam images are attached to this turn. Do not claim to see the user or their surroundings, and do not infer whether a camera is active.";
  const webSearchLine = webSearch
    ? "Web search: available. Public websites and current facts are looked up on the web, not on the local drive. Results for this turn are in the WEB SEARCH section when a lookup runs. Use that section for web addresses. Do not claim a search ran when that section is absent."
    : "Web search: not available on this turn. Do not claim you looked up the public web.";
  const localDriveLine = localDrive
    ? "Local drive: read-only access to the X: drive. Excerpts appear in LOCAL DRIVE READS when a file or folder on this computer was opened. That drive is not the public web, and you cannot change files."
    : "Local drive: not available on this turn. Do not claim you opened files on this computer.";

  return [
    "== CURRENT TURN CAPABILITIES ==",
    "Text input: available.",
    "Audio input to the language model: not provided.",
    "Audio output from the language model: text only; separate text-to-speech may be used afterward.",
    `Visual context: ${visualContext}`,
    webSearchLine,
    localDriveLine,
    "Describe only sensory information actually supplied in this turn; do not claim physical senses or access beyond these capabilities.",
  ].join("\n");
}
