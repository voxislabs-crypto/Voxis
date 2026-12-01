import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Amy is Piper's calm American assistant voice. Lessac narrates. Ryan and Alba
// read as characters. The platform voice should sound like it was already here.
export const GUIDE_PIPER_VOICE = "en_US-amy-medium";

export function resolveGuidePiperModelPath() {
  const modelsDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "voice-services",
    "piper",
    "models",
  );
  const modelPath = path.join(modelsDir, `${GUIDE_PIPER_VOICE}.onnx`);
  return existsSync(modelPath) ? modelPath : "";
}

export function guideSpeechText(text) {
  return String(text || "")
    .replace(/```json[\s\S]*?```/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\{\s*"action"\s*:\s*"(?:create_persona|update_persona)"[\s\S]*$/i, " ")
    .replace(/[*_#>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildGuideSpeechRequest(text) {
  return {
    text: guideSpeechText(text),
    personality: {
      id: 0,
      name: "Voxis",
      speechStyle: "Measured and plain. Direct about the work, never performed.",
      moodState: { valence: 0.1, arousal: -0.2, dominance: 0.15 },
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.15 },
      vocalMannerisms: { frequency: 0, items: [] },
      expressionStyle: { energy: "low" },
      quirks: [],
      traits: [],
    },
    voiceProfile: {
      enabled: true,
      autoplay: false,
      engine: "piper",
      pitch: 1,
      rate: 0.94,
      preferredVoice: GUIDE_PIPER_VOICE,
      providerVoice: GUIDE_PIPER_VOICE,
      providerModel: "",
      piperModelPath: resolveGuidePiperModelPath(),
      piperSpeaker: null,
    },
  };
}
