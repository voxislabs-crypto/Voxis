import { getSttRuntimeConfig } from "../models/settingsModel.js";
import { transcribeWithFish } from "./fishTranscription.js";

function normalizeAudioBase64(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    return "";
  }

  const match = raw.match(/^data:.*?;base64,(.+)$/i);
  return (match ? match[1] : raw).replace(/\s+/g, "");
}

function sttError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export async function transcribeAudioBase64({ audioBase64, mimeType = "audio/webm", language = "auto" }) {
  const config = getSttRuntimeConfig();
  if (!config.enabled) {
    throw sttError("STT runtime is disabled.", 400);
  }

  const normalizedBase64 = normalizeAudioBase64(audioBase64);
  if (!normalizedBase64) {
    throw sttError("audioBase64 is required.", 400);
  }

  const buffer = Buffer.from(normalizedBase64, "base64");
  if (!buffer.length) {
    throw sttError("audioBase64 did not decode into audio bytes.", 400);
  }

  if (buffer.length > config.maxAudioBytes) {
    throw sttError(`Audio file exceeds max size of ${config.maxAudioBytes} bytes.`, 413);
  }

  const requested = String(language || "").trim();
  const configured = String(config.language || "").trim();
  const spokenLanguage = requested && requested.toLowerCase() !== "auto"
    ? requested
    : (configured && configured.toLowerCase() !== "auto" ? configured : "en");

  return transcribeWithFish({
    audio: buffer,
    mediaType: mimeType || "audio/webm",
    language: spokenLanguage,
  });
}
