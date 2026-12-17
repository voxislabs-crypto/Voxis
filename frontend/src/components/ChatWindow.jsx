import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useAuth } from "@clerk/react";
import { useAuthFetch } from "../hooks/useAuthFetch.js";
import { getApiErrorMessage, readApiResponsePayload } from "../lib/apiResponse.js";
import { ensureTtsPlaybackCache, readReusableTtsClip, rememberTtsClip } from "../utils/ttsCache.js";
import {
  choosePiperVoice,
  formatQuickPiperLabel,
  isFemaleCloudVoice,
  piperPresentation,
  piperUseCase,
} from "../utils/piperVoiceLabel.js";
import {
  collectFishSpeechPieces,
  collectTwoSentenceSpeech,
  createSpeechSession,
  normalizeSpeechChunk,
  reconcileFinalSpeech,
  replaceGeneration,
  requeueUnfinished,
  settlePlaybackCompleted,
  settlePlaybackStarted,
  settleSynthesis,
  speechTurnDecision,
  submitSentence,
  takeNextPending,
  takeNextReady,
} from "../voice/speechPlaybackQueue.js";
import { stripSfxCues } from "../voice/sfxCueText.js";
import { isSoproSentenceStream, readSoproSentenceStream } from "../voice/soproSentenceStream.js";
import { playableAudioBlob } from "../voice/playableWav.js";
import { beginClipPlayback as startPreparedClip } from "../voice/clipPlayback.js";
import { sfxPauseBeforeMs, sfxTargetSeconds, shouldInterruptSpeechForSfx } from "../voice/sfxSchedule.js";
import { getPersonaSfxTags, isPersonaSfxAllowed, SFX_TEMPORARILY_DISABLED } from "../voice/sfxTagPolicy.js";
import DriveReadList from "./DriveReadList.jsx";
import VisionCapture from "./VisionCapture.jsx";
import VisualMemoryPanel from "./VisualMemoryPanel.jsx";
import {
  selectFreshVisionFrames,
  shouldClearVisionFramesAfterSend,
} from "../lib/visionFrameQuality.js";
import NeuralCore from "./NeuralCore.jsx";
import AvatarCore from "./AvatarCore.jsx";
import PerformancePlayer from "./PerformancePlayer.jsx";
import usePrefersReducedMotion from "../hooks/usePrefersReducedMotion.js";
import { interpretEmotionSpectrum } from "../lib/emotionSpectrum.js";
import { createLiveCallHearing, createLiveKitVoiceSession } from "../voice/live-call/VoiceSessionCoordinator.js";
import { createPhoneBrainAdapter } from "../voice/live-call/phoneBrainAdapter.js";
import { createLiveCallCaptureAdapter } from "../voice/live-call/CaptureAdapter.js";
import { createSidecarCaptureAdapter, liveCallUsesSidecar } from "../voice/live-call/sidecarCapture.js";
import { createLiveCallPlaybackAdapter } from "../voice/live-call/PlaybackAdapter.js";

const TTS_DEBUG_PROVIDER_LOCK = String(import.meta.env.VITE_TTS_DEBUG_PROVIDER_LOCK ?? "true").trim().toLowerCase() !== "false";
const TTS_DISABLE_KOKORO = String(import.meta.env.VITE_TTS_DISABLE_KOKORO ?? "false").trim().toLowerCase() === "true";
const DEFAULT_DISABLE_NEURONMAP_3D = String(import.meta.env.VITE_DISABLE_NEURONMAP_3D ?? "true").trim().toLowerCase() !== "false";
const VOICE_CAPTURE_RESTART_DELAY_MS = 220;
const VOICE_CAPTURE_SILENCE_MIN_MS = 3_000;
const VOICE_CAPTURE_SILENCE_MAX_MS = 7_000;
const VOICE_CAPTURE_SILENCE_TIMEOUT_MS = Math.max(
  VOICE_CAPTURE_SILENCE_MIN_MS,
  Math.min(
    VOICE_CAPTURE_SILENCE_MAX_MS,
    Number(import.meta.env.VITE_VOICE_CAPTURE_SILENCE_TIMEOUT_MS ?? 5_000) || 5_000,
  ),
);
const CUSTOM_CARTESIA_VOICE_OPTION = "__custom_cartesia_voice__";
const CUSTOM_ELEVENLABS_VOICE_OPTION = "__custom_elevenlabs_voice__";
const CUSTOM_ELEVENLABS_MODEL_OPTION = "__custom_elevenlabs_model__";
const CARTESIA_QUICK_VOICE_OPTIONS = [
  { id: "a0e99841-438c-4a64-b679-ae501e7d6091", label: "Sonic default" },
  { id: "694f9389-aac1-45b6-b726-9d9369183238", label: "Warm Narrator" },
  { id: "2ee87190-8f84-4925-97da-e52547f9462c", label: "Balanced Voice" },
];
const ELEVENLABS_QUICK_VOICE_OPTIONS = [
  { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel (default)" },
  { id: "EXAVITQu4vr4xnSDxMaL", label: "Bella" },
  { id: "TxGEqnHWrfWFTfGW9XjX", label: "Josh" },
  { id: "VR6AewLTigWG4xSOukaG", label: "Arnold" },
  { id: "ErXwobaYiN019PkySvjV", label: "Antoni" },
];
const ELEVENLABS_QUICK_MODEL_OPTIONS = [
  { id: "eleven_multilingual_v2", label: "Multilingual v2 (default)" },
];

function normalizeVoiceEngineForDebug(engine) {
  const normalized = String(engine || "auto").trim().toLowerCase();
  if (!TTS_DEBUG_PROVIDER_LOCK) {
    if (TTS_DISABLE_KOKORO && normalized === "kokoro") {
      return "auto";
    }
    return normalized || "auto";
  }

  const locked = TTS_DISABLE_KOKORO
    ? ["auto", "cartesia", "openvoice", "sopro"]
    : ["auto", "kokoro", "cartesia", "openvoice", "sopro"];
  return locked.includes(normalized) ? normalized : "auto";
}

// Lightweight EPF detection — mirrors backend isPerformanceOutput
function isEPF(text) {
  const raw = String(text || "");
  return /\[\[[A-Za-z]+\d+\]\]/.test(raw) && (/^\[:\]/m.test(raw) || /^\[\d+(?:\.\d+)?:\]\s+[^\n]+/m.test(raw));
}

function stripInlineMetadataTokens(text) {
  const source = String(text || "");
  const metadataPattern = /\b(?:mosic|music|bpm|duration_secs|good_crop)\s*:\s*-?\d+(?:\.\d+)?/gi;
  const first = metadataPattern.exec(source);
  if (!first) {
    return source.trim();
  }
  return source.slice(0, first.index).trim();
}

function extractEPFDialogue(text) {
  const dialogueLines = String(text || "")
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter((line) => {
      // Plain continuation line: [:]
      if (line.startsWith("[:]") && line.length > 3) return true;
      // Timestamp line with trailing text: [12.0:] Spoken lyric here
      // Long trailing text (> 200 chars) is audio-direction prose — skip it.
      const tm = line.match(/^\[[\d.]+:\]\s+(.+)/);
      return tm && tm[1].length < 200;
    })
    .map((line) => stripInlineMetadataTokens(line.replace(/^\[(?::|[\d.]+):\]\s*/, "")))
    .filter(Boolean);

  return dialogueLines.join("\n");
}

const chatStyles = `
  .chat-shell {
    display: grid;
    gap: 16px;
  }

  .chat-placeholder,
  .chat-card {
    border: 1px solid rgba(0, 180, 255, 0.12);
    border-radius: 22px;
    background: rgba(6, 14, 28, 0.72);
    overflow: hidden;
  }

  .chat-card {
    position: relative;
  }

  .chat-placeholder {
    padding: 24px;
    color: var(--muted);
    line-height: 1.7;
  }

  .chat-header {
    padding: 18px 20px;
    border-bottom: 1px solid rgba(0, 180, 255, 0.08);
    background: rgba(0, 180, 255, 0.04);
  }

  .chat-header-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .chat-header h3 {
    margin: 0 0 6px;
    font-size: 1.05rem;
    font-weight: 700;
    color: var(--text);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .header-avatar-wrap {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }

  .mood-dot {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
    box-shadow: 0 0 10px var(--mood-dot-glow, rgba(0, 234, 255, 0.45));
  }

  .chat-header p {
    margin: 0;
    color: var(--muted);
    font-size: 0.88rem;
    line-height: 1.6;
  }

  .mood-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid rgba(0, 180, 255, 0.07);
  }

  .mood-zone-badge {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    flex-shrink: 0;
  }

  .mood-emotion-label {
    font-size: 0.72rem;
    color: rgba(190, 230, 255, 0.75);
    flex-shrink: 0;
  }

  .mood-vad-pair {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }

  .mood-vad-stat {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }

  .mood-vad-label {
    font-size: 0.52rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: rgba(0, 180, 255, 0.45);
  }

  .mood-vad-value {
    font-size: 0.7rem;
    font-weight: 800;
    color: rgba(200, 240, 255, 0.9);
    font-family: monospace;
    min-width: 3ch;
    text-align: center;
  }

  .mood-drift-svg {
    flex: 1;
    min-width: 48px;
    max-width: 120px;
    height: 18px;
    opacity: 0.75;
  }

  .sys-observer {
    border-bottom: 1px solid rgba(0, 180, 255, 0.07);
    background: rgba(3, 10, 22, 0.92);
  }

  .sys-observer-inner {
    padding: 14px 20px 16px;
  }

  .sys-observer-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 10px;
  }

  .sys-observer-card {
    background: rgba(0, 180, 255, 0.04);
    border: 1px solid rgba(0, 180, 255, 0.1);
    border-radius: 10px;
    padding: 8px 10px;
  }

  .sys-observer-card-title {
    font-size: 0.56rem;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: rgba(0, 180, 255, 0.5);
    margin-bottom: 6px;
    font-weight: 700;
  }

  .sys-observer-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 3px;
  }

  .sys-observer-label {
    font-size: 0.62rem;
    color: rgba(180, 220, 245, 0.5);
    flex-shrink: 0;
  }

  .sys-observer-value {
    font-size: 0.66rem;
    font-family: monospace;
    color: rgba(200, 240, 255, 0.85);
    text-align: right;
    word-break: break-all;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sys-observer-status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.62rem;
    font-weight: 700;
  }

  .sys-observer-status::before {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.8;
  }

  .sys-observer-status.ok { color: #34d399; }
  .sys-observer-status.warn { color: #fbbf24; }
  .sys-observer-status.off { color: rgba(180, 180, 180, 0.5); }

  .sys-observer-bar-wrap {
    margin-top: 5px;
  }

  .sys-observer-bar-track {
    height: 4px;
    border-radius: 999px;
    background: rgba(0, 180, 255, 0.1);
    overflow: hidden;
  }

  .sys-observer-bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 400ms ease;
  }

  .sys-observer-bar-label {
    font-size: 0.56rem;
    color: rgba(160, 210, 240, 0.45);
    margin-top: 2px;
  }

  .debug-toggle {
    padding: 8px 12px;
    border-radius: 999px;
    border: 1px solid rgba(0, 180, 255, 0.18);
    background: rgba(0, 180, 255, 0.06);
    color: var(--accent);
    font-size: 0.8rem;
    font-weight: 700;
  }

  .message-list {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 380px;
    max-height: 520px;
    padding: 20px;
    overflow-y: auto;
  }

  .chat-neural-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
    opacity: 0.34;
  }

  .chat-neural-bg line {
    stroke: rgba(0, 200, 255, 0.22);
    stroke-width: 1;
  }

  .chat-neural-bg line.active {
    stroke: rgba(255, 132, 72, 0.44);
    stroke-width: 1.4;
  }

  .chat-neural-bg circle {
    fill: rgba(140, 214, 255, 0.42);
  }

  .message-bubble {
    max-width: 100%;
    padding: 13px 16px;
    border-radius: 18px;
    line-height: 1.7;
    white-space: pre-wrap;
    font-size: 0.95rem;
  }

  .message-bubble.user {
    align-self: flex-end;
    max-width: min(85%, 720px);
    background: linear-gradient(135deg, rgba(0, 160, 255, 0.22), rgba(0, 80, 220, 0.20));
    border: 1px solid rgba(0, 180, 255, 0.24);
    color: var(--text);
    border-bottom-right-radius: 6px;
  }

  .message-bubble.assistant {
    align-self: stretch;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    background: rgba(16, 24, 44, 0.88);
    border: 1px solid rgba(0, 180, 255, 0.08);
    color: var(--text);
    border-bottom-left-radius: 6px;
  }

  .message-bubble.live {
    border-style: dashed;
    border-color: rgba(0, 240, 255, 0.28);
    background:
      linear-gradient(135deg, rgba(0, 240, 255, 0.08), rgba(160, 32, 240, 0.10)),
      rgba(10, 18, 34, 0.92);
    box-shadow: 0 0 32px rgba(0, 200, 255, 0.12);
  }

  .live-phase {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
    color: #93ecff;
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .live-phase::before {
    content: "";
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: #00f0ff;
    box-shadow: 0 0 16px rgba(0, 240, 255, 0.8);
    animation: livePulse 1.1s ease-in-out infinite;
  }

  .debug-panel {
    margin-top: 10px;
    padding: 12px;
    border-radius: 12px;
    border: 1px solid rgba(0, 200, 120, 0.18);
    background: rgba(4, 18, 10, 0.88);
    color: #9ef0b8;
    font-size: 0.78rem;
    line-height: 1.55;
    overflow: auto;
    max-height: 260px;
    white-space: pre-wrap;
  }
  .debug-summary {
    margin-top: 10px;
    padding: 12px;
    border-radius: 12px;
    border: 1px solid rgba(0, 180, 255, 0.18);
    background: rgba(2, 16, 28, 0.88);
    color: #b6ecff;
  }

  .debug-summary-title {
    display: block;
    margin-bottom: 6px;
    color: #7fdfff;
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .debug-summary-body {
    margin: 0;
    font-size: 0.82rem;
    line-height: 1.6;
  }

  .debug-summary-meta {
    margin-top: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .debug-summary-chip {
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid rgba(0, 180, 255, 0.16);
    background: rgba(0, 180, 255, 0.08);
    color: #8ddfff;
    font-size: 0.72rem;
    font-weight: 700;
  }

  .message-role {
    display: block;
    margin-bottom: 6px;
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    opacity: 0.6;
    color: var(--accent);
  }

  .assistant-normal-main {
    white-space: pre-wrap;
  }

  .assistant-next-questions {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px dashed rgba(0, 180, 255, 0.2);
    color: rgba(188, 220, 245, 0.84);
    font-size: 0.8rem;
    line-height: 1.5;
  }

  .assistant-next-questions strong {
    display: block;
    margin-bottom: 3px;
    font-size: 0.72rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgba(123, 223, 255, 0.86);
  }

  .empty-chat {
    color: var(--muted);
    line-height: 1.7;
    font-size: 0.93rem;
  }

  .composer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 12px;
    padding: 16px 20px 18px;
    border-top: 1px solid rgba(0, 180, 255, 0.08);
    background: rgba(0, 180, 255, 0.02);
  }

  .composer.dragging {
    border-color: rgba(0, 180, 255, 0.4);
    background: rgba(0, 180, 255, 0.08);
  }

  .composer-input-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .live-call-hud {
    grid-column: 1 / -1;
    display: grid;
    gap: 4px;
    padding: 9px 12px;
    border-radius: 12px;
    border: 1px solid rgba(120, 206, 255, 0.25);
    background:
      linear-gradient(135deg, rgba(0, 188, 255, 0.14), rgba(6, 18, 38, 0.6));
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.18),
      0 10px 22px rgba(0, 90, 160, 0.25);
  }

  .live-call-hud-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .live-call-mute-btn {
    padding: 4px 12px;
    border-radius: 999px;
    border: 1px solid rgba(120, 206, 255, 0.4);
    background: rgba(10, 32, 58, 0.72);
    color: #cfeaff;
    font-size: 0.68rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }

  .live-call-mute-btn.muted {
    border-color: rgba(255, 132, 132, 0.6);
    background: rgba(120, 24, 24, 0.65);
    color: #ffd7d7;
  }

  .live-call-status {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    align-self: flex-start;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(84, 214, 126, 0.38);
    background: rgba(84, 214, 126, 0.12);
    color: #bbffd1;
    font-size: 0.68rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .live-call-status::before {
    content: "";
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: currentColor;
    box-shadow: 0 0 0 0 rgba(120, 240, 160, 0.55);
    animation: liveCallDotPulse 1.6s ease-in-out infinite;
  }

  .live-call-status.state-speaking {
    border-color: rgba(132, 212, 255, 0.55);
    background: rgba(80, 192, 255, 0.2);
    color: #d7f3ff;
  }

  .live-call-status.state-thinking {
    border-color: rgba(255, 210, 128, 0.55);
    background: rgba(255, 188, 82, 0.16);
    color: #ffefce;
  }

  .live-call-status.state-reconnecting {
    border-color: rgba(198, 172, 255, 0.55);
    background: rgba(160, 120, 255, 0.18);
    color: #efe4ff;
  }

  .live-call-bars {
    display: inline-flex;
    align-items: flex-end;
    gap: 3px;
    height: 14px;
  }

  .live-call-bars span {
    width: 3px;
    border-radius: 999px;
    background: rgba(162, 231, 255, 0.9);
    animation: liveCallBarBounce 1.2s ease-in-out infinite;
  }

  .live-call-bars span:nth-child(1) { height: 4px; animation-delay: 0ms; }
  .live-call-bars span:nth-child(2) { height: 8px; animation-delay: 120ms; }
  .live-call-bars span:nth-child(3) { height: 12px; animation-delay: 240ms; }
  .live-call-bars span:nth-child(4) { height: 7px; animation-delay: 360ms; }

  .live-call-bars.state-thinking span {
    background: rgba(255, 210, 128, 0.92);
  }

  .live-call-bars.state-speaking span {
    background: rgba(154, 232, 255, 0.95);
  }

  .live-call-bars.state-reconnecting span {
    background: rgba(206, 184, 255, 0.92);
    animation-duration: 1.8s;
  }

  .live-call-mode {
    color: rgba(163, 227, 255, 0.88);
    font-size: 0.62rem;
    font-weight: 800;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }

  .live-call-copy {
    color: rgba(198, 230, 255, 0.86);
    font-size: 0.72rem;
    line-height: 1.35;
  }

  @keyframes liveCallDotPulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(120, 240, 160, 0.5); }
    50% { box-shadow: 0 0 0 6px rgba(120, 240, 160, 0); }
  }

  @keyframes liveCallBarBounce {
    0%, 100% { transform: scaleY(0.55); opacity: 0.6; }
    50% { transform: scaleY(1); opacity: 1; }
  }

  .composer textarea {
    width: 100%;
    min-height: 88px;
    padding: 13px 16px;
    padding-right: 172px;
    border: 1px solid rgba(0, 180, 255, 0.14);
    border-radius: 16px;
    background: rgba(6, 14, 28, 0.90);
    color: var(--text);
    resize: vertical;
  }

  .composer textarea::placeholder {
    color: var(--muted);
  }

  .composer textarea:focus {
    outline: none;
    border-color: rgba(0, 180, 255, 0.42);
    box-shadow: 0 0 0 3px rgba(0, 180, 255, 0.08);
  }

  .composer-actions {
    position: absolute;
    right: 12px;
    top: 12px;
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 8px;
    padding: 6px;
    border-radius: 11px;
    border: 1px solid rgba(126, 220, 255, 0.22);
    background: rgba(4, 12, 24, 0.76);
    backdrop-filter: blur(8px);
  }

  .composer-icon-btn {
    width: 38px;
    height: 38px;
    min-width: 38px;
    flex: 0 0 38px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid rgba(0, 180, 255, 0.2);
    border-radius: 10px;
    background: rgba(0, 180, 255, 0.06);
    color: var(--accent);
    cursor: pointer;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
    transition: background 150ms, border-color 150ms, transform 100ms, box-shadow 150ms;
  }

  .composer-icon-btn:hover {
    background: rgba(0, 180, 255, 0.12);
    border-color: rgba(0, 180, 255, 0.4);
    transform: translateY(-1px);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.28),
      0 8px 18px rgba(0, 128, 214, 0.25);
  }

  .composer-icon-btn.recording {
    background: rgba(255, 96, 96, 0.2);
    border-color: rgba(255, 96, 96, 0.5);
    color: #ff6060;
    animation: recordingPulse 1.5s ease-in-out infinite;
  }

  .composer-icon-btn.live-call-active {
    background: rgba(84, 214, 126, 0.18);
    border-color: rgba(84, 214, 126, 0.5);
    color: #78f0a0;
    animation: liveCallPulse 1.8s ease-in-out infinite;
  }

  .composer-icon-btn.voice-input-btn {
    border-color: rgba(255, 146, 124, 0.26);
    background: rgba(255, 118, 90, 0.1);
    color: #ffb9a8;
  }

  .composer-icon-btn.voice-input-btn:hover {
    border-color: rgba(255, 172, 154, 0.46);
    background: rgba(255, 118, 90, 0.2);
  }

  .composer-icon-btn.live-call-btn {
    border-color: rgba(122, 221, 255, 0.34);
    background: rgba(30, 180, 255, 0.14);
    color: #a8edff;
  }

  .live-call-reactor {
    position: relative;
    width: 38px;
    height: 38px;
    min-width: 38px;
    flex: 0 0 38px;
    display: grid;
    place-items: center;
    --reactor-level: 0;
  }

  .live-call-reactor-ring {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    border: 1px solid rgba(122, 221, 255, 0.34);
    opacity: 0;
    transform: scale(0.9);
    pointer-events: none;
  }

  .live-call-reactor-core {
    position: absolute;
    inset: 2px;
    border-radius: 999px;
    background: radial-gradient(circle, rgba(100, 228, 255, 0.2), rgba(100, 228, 255, 0));
    filter: blur(2px);
    opacity: 0;
    pointer-events: none;
  }

  .live-call-reactor.active .live-call-reactor-ring {
    opacity: 1;
    animation: reactorPulse 1.5s ease-in-out infinite;
    box-shadow: 0 0 calc(4px + var(--reactor-level) * 18px) rgba(122, 221, 255, calc(0.15 + var(--reactor-level) * 0.5));
  }

  .live-call-reactor.active .live-call-reactor-core {
    opacity: calc(0.2 + var(--reactor-level) * 0.9);
    animation: reactorGlow 1.8s ease-in-out infinite;
    transform: scale(calc(0.9 + var(--reactor-level) * 0.2));
  }

  .live-call-reactor.state-speaking .live-call-reactor-ring {
    border-color: rgba(138, 225, 255, 0.7);
    animation-duration: 1.05s;
  }

  .live-call-reactor.state-thinking .live-call-reactor-ring {
    border-color: rgba(255, 210, 128, 0.74);
    animation-duration: 1.35s;
  }

  .live-call-reactor.state-reconnecting .live-call-reactor-ring {
    border-color: rgba(198, 172, 255, 0.72);
    animation-duration: 2s;
  }

  .live-call-reactor.state-listening .live-call-reactor-ring {
    border-color: rgba(120, 240, 160, 0.72);
    animation-duration: 1.2s;
  }

  .composer-icon-btn.attach-btn {
    border-color: rgba(150, 180, 255, 0.28);
    background: rgba(110, 130, 220, 0.14);
    color: #ced9ff;
  }

  @keyframes recordingPulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(255, 96, 96, 0.4); }
    50% { box-shadow: 0 0 0 8px rgba(255, 96, 96, 0); }
  }

  @keyframes liveCallPulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(84, 214, 126, 0.38); }
    50% { box-shadow: 0 0 0 8px rgba(84, 214, 126, 0); }
  }

  @keyframes reactorPulse {
    0%, 100% { transform: scale(0.9); opacity: 0.45; }
    50% { transform: scale(1.08); opacity: 0.95; }
  }

  @keyframes reactorGlow {
    0%, 100% { transform: scale(0.92); opacity: 0.35; }
    50% { transform: scale(1.12); opacity: 0.7; }
  }

  .composer-icon-btn svg {
    width: 18px;
    height: 18px;
  }

  .composer-file-preview {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 8px;
    background: rgba(0, 180, 255, 0.06);
    border: 1px solid rgba(0, 180, 255, 0.2);
    font-size: 0.8rem;
    color: var(--text);
  }

  .composer-file-preview-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .composer-file-preview-remove {
    padding: 4px 8px;
    border: none;
    border-radius: 4px;
    background: rgba(255, 96, 96, 0.15);
    color: #ff6060;
    font-size: 0.7rem;
    font-weight: 700;
    cursor: pointer;
    transition: background 150ms;
  }

  .composer-file-preview-remove:hover {
    background: rgba(255, 96, 96, 0.25);
  }

  .composer > button {
    align-self: end;
    padding: 13px 22px;
    border: 0;
    border-radius: 999px;
    background: linear-gradient(135deg, var(--accent), var(--accent-deep));
    color: #fff;
    font-weight: 800;
    box-shadow: 0 4px 16px rgba(0, 160, 255, 0.28);
    transition: opacity 180ms, transform 180ms;
  }

  .composer > button:hover:not(:disabled) {
    transform: translateY(-1px);
  }

  .composer > button:disabled {
    opacity: 0.55;
    cursor: wait;
  }

  .text-button {
    margin-top: 14px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font-weight: 700;
  }

  /* ── Quick Voice Panel ─────────────────────────────────────── */
  .voice-panel {
    padding: 14px 20px 0;
    border-top: 1px solid rgba(0, 180, 255, 0.07);
    background: rgba(0, 20, 46, 0.28);
  }

  .voice-panel-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
    margin-bottom: 12px;
  }

  .voice-provider-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid rgba(0, 180, 255, 0.2);
    background: rgba(0, 180, 255, 0.06);
    color: rgba(140, 224, 255, 0.9);
    font-size: 0.63rem;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .voice-provider-badge.pending {
    border-color: rgba(255, 210, 120, 0.35);
    background: rgba(255, 190, 60, 0.12);
    color: rgba(255, 222, 152, 0.95);
  }

  .voice-provider-badge.ok {
    border-color: rgba(62, 216, 164, 0.42);
    background: rgba(22, 190, 132, 0.16);
    color: rgba(144, 244, 210, 0.95);
  }

  .voice-provider-badge.alert {
    border-color: rgba(255, 115, 115, 0.55);
    background: rgba(255, 96, 96, 0.16);
    color: rgba(255, 188, 188, 0.98);
    box-shadow: 0 0 12px rgba(255, 96, 96, 0.2);
  }

  .voice-panel-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.67rem;
    font-weight: 800;
    letter-spacing: 0.17em;
    text-transform: uppercase;
    color: rgba(0, 200, 255, 0.50);
    font-family: "JetBrains Mono", "Courier New", monospace;
  }

  .voice-panel-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 6px var(--accent);
    animation: vcp-blink 1.6s ease-in-out infinite;
  }

  @keyframes vcp-blink {
    0%, 100% { opacity: 1; }
    50%       { opacity: 0.2; }
  }

  .voice-open-lab {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(0, 180, 255, 0.22);
    background: rgba(0, 180, 255, 0.06);
    color: var(--accent);
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    transition: background 150ms ease, box-shadow 150ms ease;
  }

  .voice-open-lab:hover {
    background: rgba(0, 180, 255, 0.12);
    box-shadow: 0 0 10px rgba(0, 200, 255, 0.14);
  }

  .voice-panel-toggle {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(120, 240, 255, 0.32);
    background: rgba(0, 234, 255, 0.10);
    color: #8ef2ff;
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    transition: background 150ms ease, box-shadow 150ms ease;
  }

  .voice-panel-toggle:hover {
    background: rgba(0, 234, 255, 0.18);
    box-shadow: 0 0 10px rgba(0, 200, 255, 0.2);
  }

  .voice-panel-collapsed .voice-panel-header {
    margin-bottom: 0;
  }

  .voice-toggles {
    display: flex;
    flex-wrap: wrap;
    gap: 18px;
    margin-bottom: 12px;
  }

  .voice-toggle {
    display: flex;
    align-items: center;
    gap: 9px;
    cursor: pointer;
    user-select: none;
  }

  .voice-toggle input[type="checkbox"] {
    position: absolute;
    opacity: 0;
    width: 0;
    height: 0;
  }

  .voice-toggle-track {
    position: relative;
    flex-shrink: 0;
    width: 34px;
    height: 19px;
    border-radius: 10px;
    background: rgba(0, 180, 255, 0.09);
    border: 1px solid rgba(0, 180, 255, 0.18);
    transition: background 200ms ease, border-color 200ms ease, box-shadow 200ms ease;
  }

  .voice-toggle-track::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: rgba(0, 180, 255, 0.30);
    transition: transform 200ms ease, background 200ms ease, box-shadow 200ms ease;
  }

  .voice-toggle input:checked + .voice-toggle-track {
    background: rgba(0, 200, 255, 0.16);
    border-color: rgba(0, 200, 255, 0.50);
    box-shadow: 0 0 8px rgba(0, 200, 255, 0.20);
  }

  .voice-toggle input:checked + .voice-toggle-track::after {
    transform: translateX(15px);
    background: var(--accent);
    box-shadow: 0 0 7px rgba(0, 200, 255, 0.75);
  }

  .voice-toggle-label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--muted);
  }

  .voice-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 9px;
    padding-bottom: 14px;
  }

  .voice-telemetry {
    margin-top: -4px;
    margin-bottom: 12px;
    font-size: 0.66rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgba(168, 224, 255, 0.8);
    line-height: 1.45;
  }

  @keyframes personality-event-fadein {
    from { opacity: 0; transform: translateY(6px) scale(0.96); }
    to   { opacity: 1; transform: translateY(0) scale(1); }
  }

  .personality-events {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
  }

  .personality-event-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 10px 5px 9px;
    border-radius: 20px;
    border: 1px solid rgba(255, 200, 80, 0.3);
    background: rgba(255, 175, 40, 0.08);
    color: rgba(255, 215, 100, 0.9);
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    animation: personality-event-fadein 220ms ease forwards;
    box-shadow: 0 0 10px rgba(255, 200, 60, 0.10);
    max-width: 100%;
  }

  .personality-event-chip.catchphrase {
    border-color: rgba(255, 200, 80, 0.34);
    background: rgba(255, 175, 40, 0.1);
  }

  .personality-event-chip.voice-tag {
    border-color: rgba(90, 210, 255, 0.34);
    background: rgba(50, 180, 255, 0.1);
    color: rgba(170, 235, 255, 0.92);
  }

  .personality-event-label {
    font-size: 0.58rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: rgba(255, 220, 150, 0.66);
    white-space: nowrap;
  }

  .personality-event-chip.voice-tag .personality-event-label {
    color: rgba(150, 225, 255, 0.72);
  }

  .personality-event-text {
    font-style: italic;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 220px;
  }

  .personality-event-count {
    margin-left: 4px;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 0.56rem;
    letter-spacing: 0.08em;
    border: 1px solid rgba(255, 220, 150, 0.35);
    color: rgba(255, 235, 190, 0.9);
    background: rgba(255, 220, 150, 0.1);
  }

  .expressive-speech {
    margin-top: 2px;
    margin-bottom: 10px;
    padding: 6px 11px;
    border-left: 2px solid rgba(180, 130, 255, 0.45);
    background: rgba(150, 90, 255, 0.06);
    border-radius: 0 7px 7px 0;
    font-size: 0.78rem;
    font-style: italic;
    color: rgba(210, 180, 255, 0.88);
    line-height: 1.4;
    letter-spacing: 0.01em;
  }

  .expressive-speech-label {
    display: block;
    font-size: 0.56rem;
    font-style: normal;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: rgba(180, 130, 255, 0.55);
    margin-bottom: 3px;
  }

  .voice-btn {
    padding: 9px 15px;
    border: none;
    border-radius: 9px;
    background: linear-gradient(135deg, var(--accent), var(--accent-deep));
    color: #fff;
    font-weight: 800;
    font-size: 0.8rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    box-shadow: 0 3px 12px rgba(0, 160, 255, 0.24);
    cursor: pointer;
    transition: box-shadow 160ms ease, transform 100ms ease;
  }

  .voice-btn:hover {
    box-shadow: 0 5px 18px rgba(0, 160, 255, 0.38);
    transform: translateY(-1px);
  }

  .voice-btn:active { transform: translateY(0); }

  .voice-btn.sec {
    background: rgba(0, 180, 255, 0.06);
    border: 1px solid rgba(0, 180, 255, 0.20);
    color: var(--accent);
    box-shadow: none;
  }

  .voice-btn.sec:hover {
    background: rgba(0, 180, 255, 0.10);
    box-shadow: 0 0 10px rgba(0, 200, 255, 0.12);
  }

  .voice-btn:disabled {
    opacity: 0.40;
    cursor: not-allowed;
    transform: none !important;
    box-shadow: none !important;
  }

  .audio-player {
    width: 100%;
    margin-top: 10px;
    margin-bottom: 2px;
    border-radius: 8px;
    accent-color: var(--accent);
  }

  .audio-player.audio-player-parked {
    position: fixed;
    left: 0;
    top: 0;
    width: 1px;
    height: 1px;
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }

  .speed-control {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 5px;
  }

  .speed-control-label {
    font-size: 0.68rem;
    letter-spacing: 0.10em;
    text-transform: uppercase;
    color: rgba(180, 130, 255, 0.55);
    margin-right: 3px;
  }

  .speed-btn {
    padding: 3px 9px;
    border: 1px solid rgba(0, 180, 255, 0.20);
    border-radius: 6px;
    background: rgba(0, 180, 255, 0.04);
    color: var(--accent);
    font-size: 0.72rem;
    font-weight: 700;
    cursor: pointer;
    transition: background 120ms, border-color 120ms;
  }

  .speed-btn:hover {
    background: rgba(0, 180, 255, 0.10);
  }

  .speed-btn.active {
    background: rgba(0, 180, 255, 0.15);
    border-color: rgba(0, 180, 255, 0.50);
    color: #fff;
  }

  @media (max-width: 720px) {
    .composer {
      grid-template-columns: 1fr;
    }

    .composer textarea {
      padding-right: 156px;
    }

    .composer-actions {
      right: 8px;
      top: 8px;
      gap: 6px;
      padding: 4px;
      border-radius: 10px;
    }

    .composer-icon-btn,
    .live-call-reactor {
      width: 34px;
      height: 34px;
      min-width: 34px;
      flex-basis: 34px;
    }

    .composer-icon-btn {
      border-radius: 9px;
    }

    .composer-icon-btn svg {
      width: 16px;
      height: 16px;
    }

    .live-call-hud {
      padding: 8px 10px;
    }

    .live-call-copy {
      font-size: 0.68rem;
    }

    .composer > button {
      width: 100%;
    }

    .message-bubble {
      max-width: 100%;
    }

    .voice-toggles {
      flex-direction: column;
      gap: 12px;
    }
  }

  @keyframes livePulse {
    0% { transform: scale(0.85); opacity: 0.55; }
    50% { transform: scale(1.12); opacity: 1; }
    100% { transform: scale(0.85); opacity: 0.55; }
  }

  /* Cyberpunk control deck overrides */
  .chat-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 280px;
    grid-template-rows: auto auto auto;
    border-radius: 24px;
    border: 1px solid rgba(16, 226, 255, 0.16);
    background: linear-gradient(180deg, rgba(3, 10, 20, 0.96), rgba(3, 8, 18, 0.92));
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 18px rgba(0, 234, 255, 0.04);
  }

  /* Right rail: avatar panel above Quick Voice */
  .chat-side-column {
    grid-column: 2;
    grid-row: 2 / span 2;
    align-self: start;
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
    margin: 16px 16px 0 0;
  }

  .chat-side-column > .voice-panel {
    grid-column: auto;
    grid-row: auto;
    align-self: stretch;
    margin: 0;
  }

  .chat-side-column > .avatar-panel {
    grid-column: auto;
    grid-row: auto;
    order: -1;
    align-self: stretch;
    border: 1px solid rgba(0, 234, 255, 0.12);
    border-radius: 18px;
    background: linear-gradient(180deg, rgba(5, 14, 28, 0.96), rgba(4, 10, 22, 0.90));
    box-shadow: inset 0 0 18px rgba(0, 234, 255, 0.04);
  }

  .avatar-panel {
    grid-column: 1;
    grid-row: 2 / span 2;
    align-self: start;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 0;
    padding: 22px 12px 18px;
    border-right: 1px solid rgba(0, 234, 255, 0.08);
    background: linear-gradient(180deg,
      rgba(0, 234, 255, 0.03) 0%,
      rgba(180, 60, 248, 0.03) 60%,
      rgba(3, 8, 18, 0.0) 100%);
    position: relative;
    overflow: hidden;
  }

  .avatar-panel::before {
    content: "";
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 1px;
    background: linear-gradient(90deg, transparent, rgba(0, 234, 255, 0.18), transparent);
  }

  .avatar-panel-orb {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 110px;
    height: 110px;
    flex-shrink: 0;
  }

  .avatar-panel-orb .avatar-core {
    --size: 96px !important;
  }

  .avatar-panel-name {
    margin-top: 14px;
    font-size: 0.82rem;
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #c8f0ff;
    text-align: center;
  }

  .avatar-panel-mood {
    margin-top: 10px;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    text-align: center;
  }

  .avatar-panel-zone-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 0.62rem;
    font-weight: 800;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    border: 1px solid var(--zone-border, rgba(0, 234, 255, 0.25));
    color: var(--zone-text, rgba(0, 234, 255, 0.8));
    background: var(--zone-surface, rgba(0, 234, 255, 0.08));
    box-shadow: 0 0 14px var(--zone-glow, rgba(0, 234, 255, 0.2));
  }

  @keyframes zoneShiftPulse {
    0% { transform: scale(1); box-shadow: 0 0 0 rgba(255, 255, 255, 0); }
    48% { transform: scale(1.05); box-shadow: 0 0 16px var(--zone-glow, rgba(0, 234, 255, 0.35)); }
    100% { transform: scale(1); box-shadow: 0 0 14px var(--zone-glow, rgba(0, 234, 255, 0.2)); }
  }

  .avatar-panel-zone-pill.zone-shift {
    animation: zoneShiftPulse 520ms ease;
  }

  .avatar-panel-emotion {
    font-size: 0.66rem;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: rgba(212, 235, 255, 0.94);
    line-height: 1.45;
  }

  .avatar-panel-spectrum {
    margin-top: 2px;
    width: 100%;
    padding: 0 6px;
  }

  .avatar-panel-spectrum-track {
    position: relative;
    height: 6px;
    width: 100%;
    border-radius: 999px;
    overflow: hidden;
    border: 1px solid rgba(196, 224, 255, 0.18);
    background: linear-gradient(90deg,
      rgba(96, 165, 250, 0.8) 0%,
      rgba(52, 211, 153, 0.86) 36%,
      rgba(251, 191, 36, 0.9) 66%,
      rgba(251, 113, 133, 0.9) 100%);
  }

  .avatar-panel-spectrum-marker {
    position: absolute;
    top: 50%;
    width: 10px;
    height: 10px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.85);
    background: var(--zone-accent, #00eaff);
    box-shadow: 0 0 12px var(--zone-glow, rgba(0, 234, 255, 0.4));
    transform: translate(-50%, -50%);
    transition: left 420ms ease;
  }

  @keyframes zoneMarkerFlash {
    0% { transform: translate(-50%, -50%) scale(1); }
    50% { transform: translate(-50%, -50%) scale(1.2); }
    100% { transform: translate(-50%, -50%) scale(1); }
  }

  .avatar-panel-spectrum-marker.zone-shift {
    animation: zoneMarkerFlash 520ms ease;
  }

  .avatar-panel-intensity {
    margin-top: 4px;
    font-size: 0.56rem;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: rgba(188, 220, 245, 0.72);
  }

  .avatar-panel-drift {
    width: 100%;
    margin-top: 6px;
    border: 1px solid rgba(134, 205, 255, 0.2);
    border-radius: 10px;
    background: rgba(3, 16, 34, 0.6);
    padding: 4px 6px 5px;
  }

  .avatar-panel-drift-label {
    font-size: 0.52rem;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: rgba(169, 216, 252, 0.64);
    margin-bottom: 2px;
  }

  .avatar-panel-drift svg {
    width: 100%;
    height: 24px;
    display: block;
  }

  .avatar-panel-drift-axis {
    stroke: rgba(160, 200, 236, 0.32);
    stroke-width: 1;
    stroke-dasharray: 2 2;
  }

  .avatar-panel-drift-line {
    fill: none;
    stroke: #8de8ff;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    filter: drop-shadow(0 0 4px rgba(141, 232, 255, 0.45));
  }

  .avatar-panel-divider {
    width: 48px;
    height: 1px;
    background: linear-gradient(90deg, transparent, rgba(0, 234, 255, 0.22), transparent);
    margin: 16px 0 12px;
    flex-shrink: 0;
  }

  .avatar-panel-stats {
    display: flex;
    flex-direction: column;
    gap: 7px;
    width: 100%;
    padding: 0 4px;
  }

  .avatar-panel-stat {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .avatar-panel-stat-label {
    font-size: 0.60rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: rgba(0, 200, 255, 0.38);
  }

  .avatar-panel-bar-track {
    height: 3px;
    border-radius: 999px;
    background: rgba(0, 200, 255, 0.08);
    overflow: hidden;
  }

  .avatar-panel-bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 600ms ease;
  }

  .avatar-panel-phase {
    margin-top: auto;
    padding-top: 14px;
    width: 100%;
    text-align: center;
  }

  .avatar-panel-phase-badge {
    display: inline-block;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(0, 234, 255, 0.14);
    background: rgba(0, 234, 255, 0.05);
    font-size: 0.62rem;
    font-weight: 800;
    letter-spacing: 0.10em;
    text-transform: uppercase;
    color: rgba(0, 234, 255, 0.55);
    transition: color 300ms, border-color 300ms, background 300ms;
  }

  .avatar-panel-phase-badge.active {
    color: #00eaff;
    border-color: rgba(0, 234, 255, 0.38);
    background: rgba(0, 234, 255, 0.10);
    box-shadow: 0 0 12px rgba(0, 234, 255, 0.18);
  }

  .chat-header {
    grid-column: 1 / -1;
    padding: 16px 18px;
    border-bottom: 1px solid rgba(0, 234, 255, 0.10);
    background: linear-gradient(180deg, rgba(0, 234, 255, 0.04), rgba(255, 62, 207, 0.02));
  }

  .chat-header h3 {
    font-size: 1rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  .chat-header p {
    color: #90a8c8;
  }

  .debug-toggle {
    border-radius: 12px;
    border-color: rgba(0, 234, 255, 0.16);
    background: rgba(0, 234, 255, 0.05);
    color: #8eecff;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .visual-memory-panel {
    grid-column: 1;
    grid-row: 2;
  }

  .message-list {
    grid-column: 1;
    grid-row: 3;
    /* Keep the composer in view and leave room under the card for the Vision launcher. */
    min-height: clamp(140px, calc(100vh - 520px), 560px);
    max-height: min(88vh, 980px);
    padding: 16px 18px;
    background:
      linear-gradient(180deg, rgba(1, 7, 18, 0.82), rgba(4, 10, 22, 0.72)),
      radial-gradient(circle at top left, rgba(0, 234, 255, 0.06), transparent 40%);
  }

  .message-bubble {
    border-radius: 16px;
    backdrop-filter: blur(8px);
  }

  .message-bubble.user {
    background: linear-gradient(135deg, rgba(128, 53, 235, 0.34), rgba(39, 81, 190, 0.28));
    border-color: rgba(191, 125, 255, 0.22);
  }

  .message-bubble.assistant {
    background: linear-gradient(135deg, rgba(6, 22, 42, 0.95), rgba(9, 18, 36, 0.82));
    border-color: rgba(0, 234, 255, 0.10);
  }

  .message-role {
    color: #88f0ff;
  }

  .voice-panel {
    grid-column: 3;
    grid-row: 2 / span 2;
    align-self: start;
    margin: 16px 16px 0 0;
    padding: 14px;
    border-radius: 18px;
    border: 1px solid rgba(0, 234, 255, 0.12);
    background: linear-gradient(180deg, rgba(5, 14, 28, 0.96), rgba(4, 10, 22, 0.90));
    box-shadow: inset 0 0 18px rgba(0, 234, 255, 0.04);
  }

  .voice-quick-copy {
    color: #9ac0d8;
  }

  .voice-grid {
    grid-template-columns: 1fr;
    gap: 10px;
  }

  .voice-checkbox {
    padding-top: 0;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid rgba(0, 234, 255, 0.10);
    background: rgba(0, 234, 255, 0.04);
  }

  .voice-actions {
    flex-direction: column;
  }

  .voice-actions button {
    width: 100%;
    border-radius: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .audio-player {
    border-radius: 12px;
    opacity: 0.92;
  }

  .composer {
    position: relative;
    grid-column: 1 / -1;
    padding: 14px 18px 18px;
    border-top: 1px solid rgba(0, 234, 255, 0.08);
    background: rgba(0, 234, 255, 0.02);
  }

  .composer.has-context-meter {
    padding-bottom: 34px;
  }

  .composer textarea {
    border-radius: 14px;
    background: rgba(2, 10, 24, 0.96);
  }

  .composer > button {
    min-width: 150px;
    border-radius: 12px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  /* ── Neural activity sync — chat-card glow + avatar tilt ───── */
  @keyframes neuralCardPulse {
    0%, 100% { box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 18px rgba(0, 234, 255, 0.04); }
    50% { box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 32px rgba(0, 234, 255, 0.22), 0 0 0 1px rgba(0, 234, 255, 0.14); }
  }

  @keyframes avatarTiltThink {
    0%, 100% { transform: rotate(-2deg) scale(1.0); }
    50% { transform: rotate(2deg) scale(1.02); }
  }

  .chat-card.neural-active {
    animation: neuralCardPulse 1.4s ease-in-out infinite;
    border-color: rgba(0, 234, 255, 0.26);
  }

  .context-meter {
    position: absolute;
    z-index: 4;
    left: 18px;
    bottom: 3px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 140ms ease;
  }

  .chat-card:hover .context-meter,
  .chat-card:focus-within .context-meter,
  .context-meter.is-open {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    .context-meter {
      opacity: 1;
      pointer-events: auto;
    }
  }

  .context-meter-summary {
    display: flex;
    align-items: center;
    gap: 7px;
    width: fit-content;
    padding: 3px 8px;
    border: 1px solid rgba(0, 234, 255, 0.22);
    border-radius: 999px;
    background: rgba(4, 12, 26, 0.94);
    cursor: pointer;
  }

  .context-meter-summary:focus-visible {
    outline: 2px solid rgba(120, 224, 255, 0.8);
    outline-offset: 2px;
  }

  .context-meter.warn .context-meter-summary {
    border-color: rgba(255, 177, 77, 0.45);
  }

  .context-meter.danger .context-meter-summary {
    border-color: rgba(255, 107, 120, 0.58);
  }

  .context-meter-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 8px;
  }

  .context-meter-label {
    font-size: 0.68rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #87deff;
    font-weight: 700;
  }

  .context-meter-value {
    font-size: 0.78rem;
    color: #d4f4ff;
    font-variant-numeric: tabular-nums;
  }

  .context-meter-track {
    width: 100%;
    height: 8px;
    border-radius: 999px;
    background: rgba(148, 220, 255, 0.14);
    overflow: hidden;
  }

  .context-meter-fill {
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, #16c9ff 0%, #55efc4 58%, #ffc76b 100%);
    transition: width 160ms ease;
  }

  .context-meter-meta {
    margin-top: 8px;
    display: flex;
    justify-content: space-between;
    gap: 10px;
    font-size: 0.7rem;
    color: #8fb3c8;
    font-variant-numeric: tabular-nums;
  }

  .context-meter-details {
    position: absolute;
    left: 0;
    bottom: 100%;
    width: min(280px, calc(100vw - 56px));
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid rgba(0, 234, 255, 0.2);
    background: rgba(3, 10, 22, 0.96);
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.34);
    opacity: 0;
    pointer-events: none;
    transform: translateY(4px);
    transition: opacity 140ms ease, transform 140ms ease;
  }

  .context-meter.is-open .context-meter-details {
    opacity: 1;
    pointer-events: auto;
    transform: translateY(0);
  }

  @media (hover: hover) {
    .context-meter:hover .context-meter-details,
    .context-meter-summary:focus-visible + .context-meter-details {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
    }
  }

  .context-meter-details-title {
    margin-bottom: 8px;
    color: #d8f6ff;
    font-size: 0.73rem;
    font-weight: 700;
  }

  .context-meter-details-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px 10px;
    font-size: 0.72rem;
    line-height: 1.4;
  }

  .context-meter-details-grid dt {
    color: #81bad1;
  }

  .context-meter-details-grid dd {
    margin: 0;
    color: #eefbff;
    text-align: right;
    word-break: break-word;
  }

  .avatar-panel-orb.thinking-tilt {
    animation: avatarTiltThink 1.6s ease-in-out infinite;
  }

  @media (max-width: 980px) {
    .chat-card {
      grid-template-columns: 1fr;
      grid-template-rows: auto;
    }

    .avatar-panel {
      display: none;
    }

    .chat-side-column {
      display: contents;
    }

    .chat-side-column > .voice-panel {
      margin: 0 16px 16px;
    }

    .message-list {
      grid-column: 1;
      grid-row: 3;
    }

    .visual-memory-panel {
      grid-column: 1;
      grid-row: 2;
    }

    .voice-panel {
      grid-column: 1;
      grid-row: 4;
      margin: 0 16px 16px;
    }

    .composer textarea {
      padding-right: 172px;
    }

    .composer-actions {
      right: 10px;
      top: 10px;
      gap: 6px;
      padding: 5px;
    }

    .live-call-hud {
      max-width: calc(100% - 8px);
    }
  }

  @media (min-width: 981px) {
    /* Core widget lives inside the right rail, under Quick Voice. */
    .chat-side-column > .neural-hud {
      position: static;
      width: 100%;
      align-items: center;
    }

    .chat-side-column .neural-mini-preview,
    .chat-side-column .neural-tip {
      display: none;
    }
  }
`;

function resolvePerformanceTier(profile, mode, prefersReducedMotion) {
  if (prefersReducedMotion) {
    return "light";
  }

  const tier = String(profile?.performanceTier || "").trim().toLowerCase();
  if (["light", "balanced", "full"].includes(tier)) {
    return tier;
  }

  return mode === "kids" ? "light" : "balanced";
}

function formatAssistantContentForMode(content, mode) {
  const text = String(content || "");
  if (mode !== "normal" || !text.trim()) {
    return { main: text, nextQuestions: "" };
  }

  const answerSection = text.match(
    /(?:^|\n)\s*(?:1\)\s*)?Answer\s*:?\s*\n([\s\S]*?)(?=\n\s*2\)\s*Evidence|\n\s*3\)\s*Uncertainty|\n\s*4\)\s*Next Questions|$)/i,
  );

  if (answerSection?.[1]) {
    return { main: String(answerSection[1]).trim(), nextQuestions: "" };
  }

  const stripped = text
    .replace(/\n?\s*2\)\s*Evidence\s*[\s\S]*?(?=\n\s*3\)\s*Uncertainty|\n\s*4\)\s*Next Questions|$)/i, "")
    .replace(/\n?\s*3\)\s*Uncertainty\s*[\s\S]*?(?=\n\s*4\)\s*Next Questions|$)/i, "")
    .replace(/\n?\s*4\)\s*Next Questions\s*[\s\S]*$/i, "")
    .replace(/^\s*(?:1\)\s*)?Answer\s*:?\s*\n?/i, "")
    .trim();

  return { main: stripped, nextQuestions: "" };
}

function getAssistantDisplayContent(message, mode) {
  const rawContent = String(message?.content || "");
  const plannedDisplay = String(message?.utterancePlan?.displayText || "");
  const displayContent = String(message?.displayContent || plannedDisplay || "");
  let chatVisibleContent = mode === "scientist"
    ? rawContent
    : displayContent || extractEPFDialogue(rawContent) || rawContent;

  // Strip explicit SFX cues from display (sounds are handled by overlays)
  chatVisibleContent = stripSfxCues(chatVisibleContent);

  return formatAssistantContentForMode(chatVisibleContent, mode);
}

function getAssistantSpeechContent(message) {
  const rawContent = String(message?.content || "");
  const plannedSpeech = String(message?.utterancePlan?.speechText || "");
  return plannedSpeech || String(message?.displayContent || "") || extractEPFDialogue(rawContent) || rawContent;
}

function getResponseLensSummary(debug) {
  const lens = debug?.responseLens;
  const label = String(lens?.label || lens?.id || "").trim();
  if (!label) {
    return null;
  }

  const source = String(lens?.source || "default").trim();
  const score = Number(lens?.score);
  const priorities = Array.isArray(lens?.priority)
    ? lens.priority.map((item) => String(item || "").trim()).filter(Boolean)
    : [];
  const reasons = Array.isArray(lens?.reasons)
    ? lens.reasons.map((item) => String(item || "").trim()).filter(Boolean)
    : [];

  let body = `This reply was routed through the ${label} lens.`;
  if (priorities.length > 0) {
    body += ` That means the model was pushed to ${priorities[0]}.`;
  }
  if (reasons.length > 0) {
    body += ` It was selected because ${reasons[0].charAt(0).toLowerCase()}${reasons[0].slice(1)}.`;
  } else if (source === "default") {
    body += " No stronger lens matched, so the system fell back to the persona's default focus.";
  }

  const chips = [
    `lens: ${label}`,
    `source: ${source}`,
  ];

  if (Number.isFinite(score)) {
    chips.push(`score: ${score.toFixed(2)}`);
  }

  if (debug?.flags?.embeddingsConfigured === false) {
    chips.push("memory embeddings: disabled");
    body += " Semantic memory embeddings are currently disabled, so recall ranking may be less precise.";
  }

  return {
    title: "Response Lens",
    body,
    chips,
  };
}

function isElevenLabsCreditError(error) {
  const provider = String(error?.ttsProvider || "").trim().toLowerCase();
  if (provider === "cartesia") {
    return false;
  }
  const code = String(error?.ttsProviderCode || "").trim().toLowerCase();
  const httpStatus = Number(error?.httpStatus || 0);
  const providerStatus = Number(error?.ttsProviderStatus || 0);
  const quotaCode = code === "quota_exceeded"
    || code === "too_many_concurrent_requests"
    || code === "concurrent_limit_exceeded"
    || code.includes("quota");
  const limited = httpStatus === 402 || httpStatus === 429 || providerStatus === 402 || providerStatus === 429;
  if (provider === "elevenlabs" && (quotaCode || limited)) {
    return true;
  }
  return !provider && (httpStatus === 402 || code === "quota_exceeded");
}

function buildTtsErrorMessage(error) {
  const base = String(error?.message || "Failed to generate speech.").trim();
  const provider = String(error?.ttsProvider || "").trim().toLowerCase();
  const providerCode = String(error?.ttsProviderCode || "").trim().toLowerCase();
  const providerStatus = Number(error?.ttsProviderStatus || 0);
  const httpStatus = Number(error?.httpStatus || 0);
  const isHtmlErrorPage = Boolean(error?.isHtmlErrorPage);
  const ttsHealthSnapshot = error?.ttsHealthSnapshot;

  const getRoutingHint = () => {
    if (!ttsHealthSnapshot || typeof ttsHealthSnapshot !== "object") {
      return "";
    }

    const debugLockEnabled = Boolean(ttsHealthSnapshot?.routing?.debugLockEnabled);
    const allowedEngines = Array.isArray(ttsHealthSnapshot?.routing?.allowedEngines)
      ? ttsHealthSnapshot.routing.allowedEngines.map((item) => String(item || "").trim()).filter(Boolean)
      : [];
    const requestedEngine = String(ttsHealthSnapshot?.routing?.requestedEngine || "").trim().toLowerCase();
    const cartesiaConnected = Boolean(ttsHealthSnapshot?.engines?.cartesia?.connected);
    const cartesiaError = String(ttsHealthSnapshot?.engines?.cartesia?.error || "").trim();

    const parts = [];
    if (debugLockEnabled) {
      parts.push(`debug lock is on (allowed: ${allowedEngines.length ? allowedEngines.join(", ") : "none"})`);
    }
    if (requestedEngine) {
      parts.push(`requested engine=${requestedEngine}`);
    }
    if (cartesiaConnected) {
      parts.push("cartesia reports connected");
    } else if (cartesiaError) {
      parts.push(`cartesia health error: ${cartesiaError}`);
    }

    return parts.length ? ` Live TTS health: ${parts.join("; ")}.` : "";
  };

  if (isHtmlErrorPage && httpStatus === 502) {
    const effectiveLockEnabled = ttsHealthSnapshot && typeof ttsHealthSnapshot === "object"
      ? Boolean(ttsHealthSnapshot?.routing?.debugLockEnabled)
      : TTS_DEBUG_PROVIDER_LOCK;

    const lockHint = effectiveLockEnabled
      ? " Debug lock is enabled, so fallback engines may be blocked; verify the active provider credentials/voice/model or temporarily disable the lock for fallback."
      : "";

    return [
      "Speech request failed with an upstream HTML 502 before Voxis could return provider diagnostics.",
      "This usually means the reverse proxy/gateway failed while waiting on backend TTS.",
      getRoutingHint().trim(),
      "Check backend PM2 logs and nginx error logs.",
      lockHint.trim(),
      "Quick checks: /health and /health/tts.",
    ].filter(Boolean).join(" ");
  }

  if (!provider) {
    return base;
  }

  const hint = provider === "cartesia"
    ? providerStatus === 401 || providerStatus === 403
      ? "Cartesia auth failed. Re-save your Cartesia API key in Voice Provider Credentials."
      : providerStatus === 429
        ? "Cartesia rate limit hit. Retry in a moment or switch providers."
        : providerStatus === 504 || providerCode === "timeout"
          ? "Cartesia timed out. Try shorter text or verify model/voice settings."
          : providerStatus === 400 && /speed level|voice controls|invalid speed/i.test(base)
            ? "Cartesia rejected the speaking-speed control."
            : providerStatus === 400 || /voice|model/.test(providerCode)
              ? "Cartesia rejected the voice/model combo. Verify voice ID (UUID) and model."
            : "Cartesia request failed. Verify provider credentials and voice/model settings."
    : provider === "elevenlabs"
      ? providerCode === "quota_exceeded" || httpStatus === 402
        ? "ElevenLabs quota is used up. The rest of this reply can continue on Cartesia."
        : providerStatus === 429 || httpStatus === 429
          ? "ElevenLabs is rate limited. Retry shortly or use another engine."
          : "ElevenLabs request failed. Verify API key and selected voice."
      : provider === "cloud"
        ? providerStatus === 401 || providerStatus === 403
          ? "Cloud TTS auth failed. Verify TTS/OpenAI API key configuration."
          : providerStatus === 429
            ? "Cloud TTS rate limit hit. Retry shortly."
            : "Cloud TTS request failed. Verify provider settings."
        : provider === "kokoro"
          ? "Kokoro failed during synthesis. Check model preload and server resources."
          : provider === "piper"
            ? "Piper failed. Verify model path, binary, and synthesis timeout settings."
            : provider === "fish"
              ? providerCode === "timeout"
                ? "That Fish paragraph ran out of time. The rest of a long reply still speaks as its own paragraphs."
                : "Fish Audio request failed. Check the key and voice in Settings, Voice, Voice Provider Credentials."
              : "TTS provider request failed. Verify provider settings.";

  const detailSuffix = ` [provider=${provider}${providerCode ? ` code=${providerCode}` : ""}${providerStatus ? ` status=${providerStatus}` : ""}]`;
  return `${base} ${hint}${detailSuffix}`.trim();
}

async function fetchTtsHealthSnapshot(authFetch) {
  if (typeof authFetch !== "function") {
    return null;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 1800);

  try {
    const response = await authFetch("/health/tts", {
      method: "GET",
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      return null;
    }

    return {
      routing: {
        debugLockEnabled: Boolean(payload?.routing?.debugLockEnabled),
        allowedEngines: Array.isArray(payload?.routing?.allowedEngines)
          ? payload.routing.allowedEngines
          : [],
        requestedEngine: String(payload?.routing?.requestedEngine || "").trim().toLowerCase(),
      },
      engines: {
        cartesia: {
          connected: Boolean(payload?.engines?.cartesia?.connected),
          error: String(payload?.engines?.cartesia?.error || "").trim(),
        },
      },
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

const MAX_STREAM_READY_AUDIO = 3;

function coalescePersonalityEvents(events, nowMs = Date.now()) {
  const map = new Map();

  for (const rawEvent of Array.isArray(events) ? events : []) {
    const type = String(rawEvent?.type || "event").trim().toLowerCase();
    const delivery = String(rawEvent?.delivery || "overlay").trim().toLowerCase();
    const spoken = Boolean(rawEvent?.spoken);
    const text = String(rawEvent?.text || "").trim();
    const tag = String(rawEvent?.tag || "").trim();
    const labelText = text || tag;

    if (!labelText) {
      continue;
    }

    const key = `${type}:${delivery}:${spoken ? "spoken" : "silent"}:${labelText.toLowerCase()}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastSeenMs = nowMs;
      continue;
    }

    map.set(key, {
      key,
      type,
      delivery,
      spoken,
      tag,
      text,
      count: 1,
      lastSeenMs: nowMs,
    });
  }

  return Array.from(map.values());
}

function usableServerEmotionFrame(frame) {
  const zone = frame?.zone;
  const normalized = frame?.normalized;
  return Boolean(
    frame
    && typeof frame.displayLabel === "string"
    && Number.isFinite(Number(frame.intensity))
    && zone
    && typeof zone === "object"
    && typeof zone.label === "string"
    && typeof zone.accent === "string"
    && normalized
    && typeof normalized === "object"
    && Number.isFinite(Number(normalized.valence))
    && Number.isFinite(Number(normalized.arousal))
  );
}

export default function ChatWindow({
  personality,
  messages,
  liveDebug,
  stateDriftHistory = [],
  livePhase,
  liveSeq,
  liveReply,
  liveDriveReads = [],
  liveUsage,
  liveVoiceAdjustments = null,
  liveSingingActive = false,
  activeMode,
  neuralProfile,
  disableNeuronMap3d = DEFAULT_DISABLE_NEURONMAP_3D,
  isLoadingMessages,
  isSending,
  onSend,
  onRecordLiveExchange,
  onSaveVoiceProfile,
  onJumpToBuilder,
  onOpenVoiceLab,
  onStatus,
  onUpdateMemory,
  onOpenPersonaEditor,
}) {
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  const authFetch = useAuthFetch();
  const [draft, setDraft] = useState("");
  const [liveSteppedMood, setLiveSteppedMood] = useState(null);
  const [liveServerFrame, setLiveServerFrame] = useState(null);
  const [attachedFile, setAttachedFile] = useState(null);
  const [visionFrames, setVisionFrames] = useState([]);
  const [identityProfileRevision, setIdentityProfileRevision] = useState(0);
  const [autoVisualMemoryEnabled, setAutoVisualMemoryEnabled] = useState(false);
  const visionFramesRef = useRef(visionFrames);
  visionFramesRef.current = visionFrames;
  const visualMemoryContext = useMemo(() => {
    const latestUserMessage = [...(Array.isArray(messages) ? messages : [])]
      .reverse()
      .find((entry) => entry?.role === "user");
    return typeof latestUserMessage?.content === "string" ? latestUserMessage.content : "";
  }, [messages]);
  const [isRecording, setIsRecording] = useState(false);
  const [isLiveCallActive, setIsLiveCallActive] = useState(false);
  const [phonePhase, setPhonePhase] = useState("idle");
  const [liveCallMuted, setLiveCallMuted] = useState(false);
  const [liveCallDraft, setLiveCallDraft] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [voiceProfile, setVoiceProfile] = useState({
    enabled: true,
    autoplay: false,
    engine: "auto",
    pitch: 1,
    rate: 1,
    preferredVoice: "alloy",
    providerVoice: "alloy",
    kokoroVoice: "af_heart",
    elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM",
    elevenLabsModel: "eleven_multilingual_v2",
    providerModel: "gpt-4o-mini-tts",
    cartesiaVoiceId: "",
    cartesiaModel: "sonic-3",
    fishReferenceId: "",
    fishModel: "",
    sfxVolume: 1.0,
    piperModelPath: "",
    piperSpeaker: null,
  });
  const [isSavingVoice, setIsSavingVoice] = useState(false);
  const [isGeneratingAudio, setIsGeneratingAudio] = useState(false);
  const [audioUrl, setAudioUrl] = useState("");
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [currentAudioIsCached, setCurrentAudioIsCached] = useState(false);
  const [speechPlaybackRate, setSpeechPlaybackRate] = useState(1);
  const [piperVoices, setPiperVoices] = useState([]);
  const [piperVoiceNote, setPiperVoiceNote] = useState("");
  const [cartesiaVoiceOptions, setCartesiaVoiceOptions] = useState(CARTESIA_QUICK_VOICE_OPTIONS);
  const [elevenLabsVoiceOptions, setElevenLabsVoiceOptions] = useState(ELEVENLABS_QUICK_VOICE_OPTIONS);
  const [elevenLabsModelOptions, setElevenLabsModelOptions] = useState(ELEVENLABS_QUICK_MODEL_OPTIONS);
  const [voiceTelemetry, setVoiceTelemetry] = useState(null);
  const [activePersonalityEvents, setActivePersonalityEvents] = useState([]);
  const [debugMode, setDebugMode] = useState(false);
  const [sysObserverOpen, setSysObserverOpen] = useState(false);
  const [voicePanelExpanded, setVoicePanelExpanded] = useState(false);
  const [performanceText, setPerformanceText] = useState(null); // EPF text to perform
  const [emotionDrift, setEmotionDrift] = useState([]);
  const [zoneShiftActive, setZoneShiftActive] = useState(false);
  const lastGeneratedRef = useRef("");
  const lastNarrationRef = useRef("");
  const messageListRef = useRef(null);
  const audioRef = useRef(null);
  const audioUrlRef = useRef("");
  const speechPlaybackRateRef = useRef(1);
  const reactorRef = useRef(null);
  const ttsRequestAbortRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);
  const zoneShiftTimerRef = useRef(null);
  const personalityEventsTimerRef = useRef(null);
  const streamAutoplaySessionRef = useRef(null);
  const streamBatchBaselineRef = useRef(null);
  const streamStoppedSessionRef = useRef(null);
  const streamEngineOverrideRef = useRef(null);
  const pendingClipPlayRef = useRef(null);
  const clipAdvanceUrlRef = useRef("");
  const streamSentenceCursorRef = useRef(0);
  const speechSessionRef = useRef(null);
  if (!speechSessionRef.current) {
    speechSessionRef.current = createSpeechSession();
  }
  const speechAudioByIdRef = useRef(new Map());
  const playbackTicketRef = useRef(null);
  const sentencePlaylistRef = useRef(null);
  const sentencePauseTimerRef = useRef(null);
  const streamQueueProcessingRef = useRef(false);
  const fileInputRef = useRef(null);
  const recognitionRef = useRef(null);
  const recognitionRestartTimerRef = useRef(null);
  const recognitionInactivityTimerRef = useRef(null);
  const recognitionEpochRef = useRef(0);
  const recordingRequestedRef = useRef(false);
  const phoneSessionRef = useRef(null);
  const phoneActiveRef = useRef(false);
  const liveCallMutedRef = useRef(false);
  const phoneHearingRef = useRef(null);
  const phoneReplyTextRef = useRef("");
  const phonePersonalityIdRef = useRef(personality?.id ?? null);
  const phoneCaptureRef = useRef(null);
  const phonePlaybackAdapterRef = useRef(null);
  const phoneBrainRef = useRef(null);
  const phonePlaybackTurnIdRef = useRef(null);
  const personalityIdRef = useRef(personality?.id ?? null);
  personalityIdRef.current = personality?.id ?? null;
  const micAudioContextRef = useRef(null);
  const micAnalyserRef = useRef(null);
  const micDataArrayRef = useRef(null);
  const micStreamRef = useRef(null);
  const micEnergyTimerRef = useRef(null);
  const smoothedMicEnergyRef = useRef(0);
  const draftRef = useRef("");
  const pendingSfxTimelineRef = useRef([]);
  const pendingAfterSfxTagsRef = useRef([]);
  const sfxPlayQueueRef = useRef([]); // logical {type:'speak'|'sfx', ...} from sketch
  const activeSfxTimeoutsRef = useRef([]);
  const activeSfxPlayersRef = useRef([]);
  const lastSfxPlaybackKeyRef = useRef("");
  const streamPlaybackActiveRef = useRef(false);
  const [lastMessageSfx, setLastMessageSfx] = useState([]);
  const activeSfxInterruptCountRef = useRef(0); // for pausing main speech audio during SFX
  const sfxScheduleRef = useRef([]); // precomputed {tag, targetTime, event, played}
  const sfxAfterRef = useRef([]);
  const sfxCheckerRef = useRef(null);
  const sfxClockRef = useRef(null);
  const sfxArmedRef = useRef(false);
  const lastTimeRef = useRef(0);
  const lastCheckTimeRef = useRef(0);
  const streamAutoplayUsedRef = useRef(false);

  const sfxEarlyOffset = Number(personality?.vocalMannerisms?.sfxEarlyOffset ?? 0.2);

  // Reusable-ish arming logic (can be extracted to a hook/utils for other SFX types later)
  // Currently closed over sfxEarlyOffset and the refs for this component.

  function clearSfxClock() {
    if (sfxClockRef.current) {
      window.clearInterval(sfxClockRef.current);
      sfxClockRef.current = null;
    }
  }

  function sweepArmedSfx(el) {
    if (!(el instanceof HTMLAudioElement)) {
      return;
    }
    // One effect at a time. Firing every cue whose target is already behind
    // the playhead stacks the sounds on top of the voice.
    if (activeSfxPlayersRef.current.length > 0) {
      return;
    }
    const schedule = sfxScheduleRef.current || [];
    const ct = Number(el.currentTime) || 0;
    let next = null;
    for (const item of schedule) {
      if (!item || item.played || !(item.targetTime >= 0)) continue;
      if (ct + 0.04 < item.targetTime) continue;
      if (!next || item.targetTime < next.targetTime) next = item;
    }
    if (!next) return;
    next.played = true;
    playSfxTag(next.tag, el, next.event);
  }

  function ensureSfxClock(el) {
    sweepArmedSfx(el);
    if (sfxClockRef.current) {
      return;
    }
    sfxClockRef.current = window.setInterval(() => {
      const current = audioRef.current;
      if (!(current instanceof HTMLAudioElement) || current.paused) {
        return;
      }
      sweepArmedSfx(current);
    }, 50);
  }

  function rebuildSfxSchedule(el) {
    const pending = pendingSfxTimelineRef.current || [];
    const dur = Number(el?.duration);
    if (!pending.length || !Number.isFinite(dur) || dur <= 0) {
      return false;
    }
    const previous = sfxScheduleRef.current || [];
    const sched = [];
    const afters = [];
    pending.forEach((evt, idx) => {
      const delayMs = computeSfxDelayMs(evt, idx, el);
      const progress = Number(evt?.progress);
      let targetTime = Number.isFinite(progress)
        ? progress * dur
        : sfxTargetSeconds(delayMs);
      const item = {
        tag: evt.tag || evt,
        targetTime,
        event: evt,
        played: Boolean(previous[idx]?.played),
      };
      if (delayMs < 0) {
        item.targetTime = -1;
        afters.push(item);
        return;
      }
      targetTime = Math.max(sfxEarlyOffset, targetTime);
      const tagStr = String(evt.tag || "").toLowerCase();
      if (tagStr.includes("burp") && sfxPauseBeforeMs(evt) === 0) {
        const lead = Number.isFinite(progress) && progress < 0.08 ? 0.08 : 0.28;
        item.targetTime = Math.max(0.02, targetTime - lead);
      } else {
        item.targetTime = targetTime;
      }
      sched.push(item);
    });
    sfxScheduleRef.current = sched;
    sfxAfterRef.current = afters;
    return true;
  }

  function armSfxSchedule(el) {
    if (!el) return;
    rebuildSfxSchedule(el);
    if (!sfxArmedRef.current) {
      sfxArmedRef.current = true;
      const checker = () => sweepArmedSfx(el);
      el.addEventListener("timeupdate", checker);
      sfxCheckerRef.current = checker;
    }
    const schedule = sfxScheduleRef.current || [];
    if (new URLSearchParams(window.location.search).has("debug=sfx")) {
      console.log("SFX PLAYING", el.currentTime);
      console.log("SFX TARGETS", schedule.map((item) => ({ tag: item.tag, target: item.targetTime })));
    }
    ensureSfxClock(el);
  }
  const autoplayAssistantBaselineRef = useRef(0);
  const prevZoneKeyRef = useRef("");
  // Tracks the latest voice adjustments from the chat pipeline — applied to TTS requests
  const pendingVoiceAdjustmentsRef = useRef(null);
  const pendingSingingActiveRef = useRef(false);
  const prefersReducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    audioUrlRef.current = audioUrl;
  }, [audioUrl]);

  useEffect(() => {
    const pending = pendingClipPlayRef.current;
    const element = audioRef.current;
    if (!pending || pending.url !== audioUrl || !(element instanceof HTMLAudioElement)) return;
    if (speechSessionRef.current.generation !== pending.generation) return;
    if (pending.ticketId != null) {
      const ticket = playbackTicketRef.current;
      if (!ticket || ticket.id !== pending.ticketId || ticket.generation !== pending.generation) return;
    }
    // The beginClipPlayback function later in this component is the playlist
    // starter. It is hoisted, so calling that name here returns false and
    // React then crashes on the next clip trying to run that false cleanup.
    const cancel = startPreparedClip(element, pending.url, {
      playbackRate: speechPlaybackRateRef.current,
      isCurrent: () => (
        pendingClipPlayRef.current === pending
        && audioUrlRef.current === pending.url
        && speechSessionRef.current.generation === pending.generation
      ),
      onResolved: () => {
        if (pendingClipPlayRef.current !== pending || audioUrlRef.current !== pending.url) return;
        const ticket = playbackTicketRef.current;
        if (
          ticket
          && ticket.generation === pending.generation
          && (pending.ticketId == null || ticket.id === pending.ticketId)
        ) {
          settlePlaybackStarted(speechSessionRef.current, ticket.generation, ticket.id);
        }
        setIsAudioPlaying(true);
        const playingElement = audioRef.current;
        if (playingElement instanceof HTMLAudioElement) {
          if (new URLSearchParams(window.location.search).get("debug") === "audio") {
            console.info("[VOXIS AUDIO] playback audible", {
              currentTime: playingElement.currentTime,
              duration: playingElement.duration,
              readyState: playingElement.readyState,
            });
            window.requestAnimationFrame(() => {
              const frame = audioRef.current;
              console.info("[VOXIS AUDIO] playback frame", { currentTime: frame?.currentTime, duration: frame?.duration });
            });
          }
          armSfxSchedule(playingElement);
        }
      },
      onRejected: (playError) => {
        if (pendingClipPlayRef.current !== pending || audioUrlRef.current !== pending.url) return;
        if (!pending.silentAutoplayBlock) {
          onStatus?.({
            type: "info",
            message: `Audio ready — press play on the audio control below. ${playError?.message ? `(${playError.message})` : ""}`.trim(),
          });
          return;
        }
        onStatus?.({ type: "info", message: "Playback did not start or the audio stream failed. Press Play to retry." });
        setIsAudioPlaying(false);
      },
    });
    return () => {
      cancel();
    };
  }, [audioUrl]);

  const latestAssistantMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant") || null,
    [messages],
  );

  const latestAssistantDebug = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant" && message.debug)?.debug || null,
    [messages],
  );

  const latestAssistantUsage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant" && message.usage)?.usage || null,
    [messages],
  );

  const latestAssistantSpeechText = useMemo(
    () => getAssistantSpeechContent(latestAssistantMessage),
    [latestAssistantMessage],
  );

  const assistantMessageCount = useMemo(
    () => messages.reduce((count, message) => count + (message?.role === "assistant" ? 1 : 0), 0),
    [messages],
  );

  const activeUsage = liveUsage || latestAssistantUsage;
  const [contextMeterOpen, setContextMeterOpen] = useState(false);
  const contextMeterDetailsId = useId();
  const usagePercent = useMemo(() => {
    const ratio = Number(activeUsage?.percentUsed);
    if (Number.isFinite(ratio) && ratio >= 0) {
      return Math.min(100, Math.max(0, Math.round(ratio * 100)));
    }

    const total = Number(activeUsage?.totalTokens);
    const max = Number(activeUsage?.maxTokens);
    if (Number.isFinite(total) && Number.isFinite(max) && max > 0) {
      return Math.min(100, Math.max(0, Math.round((total / max) * 100)));
    }

    return 0;
  }, [activeUsage]);
  const usageModelLabel = useMemo(() => {
    const model = String(activeUsage?.model || "").trim();
    return model || "Unknown";
  }, [activeUsage]);
  const usageSourceLabel = useMemo(() => {
    return activeUsage?.source === "provider" ? "Provider-reported" : "Live estimate";
  }, [activeUsage]);

  const providerBadge = useMemo(() => {
    const chosenEngine = String(
      voiceTelemetry?.chosenEngine || voiceTelemetry?.requested || voiceProfile.engine || "auto",
    ).trim().toLowerCase() || "auto";

    if (!voiceProfile.enabled) {
      return {
        tone: "",
        label: "Voice Off",
      };
    }

    if (voiceTelemetry?.fallbackUsed) {
      return {
        tone: "alert",
        label: `Fallback -> ${chosenEngine}`,
      };
    }

    if (isGeneratingAudio) {
      return {
        tone: "pending",
        label: `Generating ${chosenEngine}`,
      };
    }

    return {
      tone: voiceTelemetry ? "ok" : "",
      label: `Provider ${chosenEngine}`,
    };
  }, [isGeneratingAudio, voiceProfile.enabled, voiceProfile.engine, voiceTelemetry]);

  const selectedCartesiaVoiceOption = useMemo(() => {
    const currentVoiceId = String(voiceProfile.cartesiaVoiceId || "").trim();
    if (!currentVoiceId) {
      return cartesiaVoiceOptions[0]?.id || CUSTOM_CARTESIA_VOICE_OPTION;
    }

    const knownVoice = cartesiaVoiceOptions.some((voice) => voice.id === currentVoiceId);
    // If in the fetched list, return the ID directly; otherwise return the ID itself
    // so the injected "(saved)" option renders as selected instead of "Custom voice ID..."
    return knownVoice ? currentVoiceId : currentVoiceId;
  }, [voiceProfile.cartesiaVoiceId, cartesiaVoiceOptions]);

  const selectedElevenLabsVoiceOption = useMemo(() => {
    const currentVoiceId = String(voiceProfile.elevenLabsVoiceId || "").trim();
    if (!currentVoiceId) {
      return elevenLabsVoiceOptions[0]?.id || CUSTOM_ELEVENLABS_VOICE_OPTION;
    }

    const knownVoice = elevenLabsVoiceOptions.some((voice) => voice.id === currentVoiceId);
    return knownVoice ? currentVoiceId : currentVoiceId;
  }, [voiceProfile.elevenLabsVoiceId, elevenLabsVoiceOptions]);

  const selectedElevenLabsModelOption = useMemo(() => {
    const currentModel = String(voiceProfile.elevenLabsModel || "").trim();
    if (!currentModel) {
      return elevenLabsModelOptions[0]?.id || CUSTOM_ELEVENLABS_MODEL_OPTION;
    }

    const knownModel = elevenLabsModelOptions.some((model) => model.id === currentModel);
    return knownModel ? currentModel : currentModel;
  }, [voiceProfile.elevenLabsModel, elevenLabsModelOptions]);

  const displayDebug = liveDebug || latestAssistantDebug;

  useEffect(() => {
    setLiveSteppedMood(null);
    setLiveServerFrame(null);
  }, [displayDebug]);

  // Keep voice adjustment refs in sync with incoming live props so they're
  // available inside requestSpeechAudio without needing a re-render.
  useEffect(() => {
    pendingVoiceAdjustmentsRef.current = liveVoiceAdjustments;
  }, [liveVoiceAdjustments]);

  useEffect(() => {
    pendingSingingActiveRef.current = liveSingingActive;
  }, [liveSingingActive]);

  useEffect(() => {
    if (!authLoaded || !isSignedIn || voiceProfile.engine !== "piper") {
      return;
    }

    let cancelled = false;
    authFetch("/api/tts/piper-voices")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) {
          throw new Error(String(data?.error || "Failed to load Piper voices."));
        }
        return data;
      })
      .then((data) => {
        if (cancelled) return;
        const voices = Array.isArray(data?.voices) ? data.voices : [];
        setPiperVoices(voices);
        const choice = choosePiperVoice(voices, voiceProfile);
        const modelFile = String(data?.defaultModelPath || "").split(/[/\\]/).pop();
        const cloudFemale = isFemaleCloudVoice(voiceProfile.providerVoice);
        if (choice.reason === "cloud-female" && choice.voice) {
          setVoiceProfile((current) => (
            current.engine === "piper" && !current.piperModelPath
              ? {
                  ...current,
                  piperModelPath: choice.voice.path,
                  providerVoice: choice.voice.id,
                  preferredVoice: choice.voice.id,
                  piperSpeaker: null,
                }
              : current
          ));
          const useCase = piperUseCase(choice.voice);
          setPiperVoiceNote(
            `Sage is a cloud voice. Piper will use ${choice.voice.label}${useCase ? ` for ${useCase}` : ""}. Save Quick Voice to keep it.`,
          );
          return;
        }
        if (!voices.length) {
          const maleDefault = piperPresentation({ id: modelFile }) === "male";
          setPiperVoiceNote(
            maleDefault
              ? `Sage is a cloud voice, so Piper ignores it. The Piper file in settings is ${modelFile}, a male voice, and that file is not on this computer.`
              : "Sage is a cloud voice, so Piper ignores it. No Piper voice files were found on this computer.",
          );
          return;
        }
        const active = voices.find((voice) => voice.path === voiceProfile.piperModelPath);
        const activeUse = active ? piperUseCase(active) : "";
        if (active && piperPresentation(active) === "male" && cloudFemale) {
          setPiperVoiceNote(`This Piper model is male${activeUse ? `: ${activeUse}` : ""}. Sage does not change it.`);
          return;
        }
        if (active && activeUse) {
          setPiperVoiceNote(`${active.label}: ${activeUse}.`);
          return;
        }
        setPiperVoiceNote("Each Piper name includes the job that voice is best at. Sage is a cloud voice and is not in this list.");
      })
      .catch((error) => {
        if (cancelled) return;
        setPiperVoices([]);
        setPiperVoiceNote(error?.message || "Piper voices could not be loaded.");
      });

    return () => {
      cancelled = true;
    };
  }, [authFetch, authLoaded, isSignedIn, voiceProfile.engine, voiceProfile.piperModelPath, voiceProfile.providerVoice]);
  // Falls back to CARTESIA_QUICK_VOICE_OPTIONS when API key is missing or the call fails.
  useEffect(() => {
    if (!authLoaded || !isSignedIn) {
      return;
    }

    const isCartesiaActive =
      voiceProfile.engine === "cartesia" ||
      (TTS_DEBUG_PROVIDER_LOCK && voiceProfile.engine === "auto");

    if (!isCartesiaActive) {
      return;
    }

    let cancelled = false;

    authFetch("/api/tts/provider-options?provider=cartesia")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(String(data?.error || "Failed to load Cartesia voices."));
        }
        return data;
      })
      .then((data) => {
        if (cancelled) return;
        const voices = Array.isArray(data?.voices) && data.voices.length
          ? data.voices.map((v) => ({ id: String(v.id || ""), label: String(v.label || v.id || "") }))
          : CARTESIA_QUICK_VOICE_OPTIONS;
        setCartesiaVoiceOptions(voices);
      })
      .catch((error) => {
        console.warn("[ChatWindow] Cartesia voice catalog fallback:", error?.message || error);
        if (!cancelled) setCartesiaVoiceOptions(CARTESIA_QUICK_VOICE_OPTIONS);
      });

    return () => { cancelled = true; };
  }, [authFetch, authLoaded, isSignedIn, voiceProfile.engine]);

  // Fetch ElevenLabs voice catalog when ElevenLabs is selected in quick voice.
  // Falls back to ELEVENLABS_QUICK_VOICE_OPTIONS when API key is missing or the call fails.
  useEffect(() => {
    if (!authLoaded || !isSignedIn) {
      return;
    }

    if (voiceProfile.engine !== "elevenlabs") {
      return;
    }

    let cancelled = false;

    authFetch("/api/tts/provider-options?provider=elevenlabs")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(String(data?.error || "Failed to load ElevenLabs voices."));
        }
        return data;
      })
      .then((data) => {
        if (cancelled) return;
        const voices = Array.isArray(data?.voices) && data.voices.length
          ? data.voices.map((v) => ({ id: String(v.id || ""), label: String(v.label || v.id || "") }))
          : ELEVENLABS_QUICK_VOICE_OPTIONS;
        const models = Array.isArray(data?.models) && data.models.length
          ? data.models.map((m) => ({ id: String(m.id || ""), label: String(m.label || m.id || "") }))
          : ELEVENLABS_QUICK_MODEL_OPTIONS;
        setElevenLabsVoiceOptions(voices);
        setElevenLabsModelOptions(models);
      })
      .catch((error) => {
        console.warn("[ChatWindow] ElevenLabs voice catalog fallback:", error?.message || error);
        if (!cancelled) setElevenLabsVoiceOptions(ELEVENLABS_QUICK_VOICE_OPTIONS);
        if (!cancelled) setElevenLabsModelOptions(ELEVENLABS_QUICK_MODEL_OPTIONS);
      });

    return () => { cancelled = true; };
  }, [authFetch, authLoaded, isSignedIn, voiceProfile.engine]);

  const pendingAssistantMessage = useMemo(() => {
    if (!isSending && !liveReply) {
      return null;
    }

    return {
      role: "assistant",
      content: liveReply || "",
      displayContent: extractEPFDialogue(liveReply || "") || liveReply || "",
      debug: displayDebug,
      driveReads: liveDriveReads,
      live: true,
      phase: livePhase,
    };
  }, [displayDebug, isSending, liveDriveReads, livePhase, liveReply]);

  const renderedMessages = useMemo(() => {
    const base = pendingAssistantMessage ? [...messages, pendingAssistantMessage] : [...messages];
    const draftText = String(liveCallDraft || "").trim();
    if (!draftText) {
      return base;
    }
    return [...base, { role: "user", content: draftText, liveCallDraft: true }];
  }, [liveCallDraft, messages, pendingAssistantMessage]);

  const performanceTier = useMemo(
    () => resolvePerformanceTier(neuralProfile, activeMode, prefersReducedMotion),
    [neuralProfile, activeMode, prefersReducedMotion],
  );

  const neuralSignal = useMemo(() => {
    const debugMood = liveSteppedMood || displayDebug?.mood?.after;
    const personalityMood = personality?.moodState;

    // Parse personality.moodState if it's a JSON string
    let parsedPersonalityMood = personalityMood;
    if (typeof personalityMood === 'string') {
      try {
        parsedPersonalityMood = JSON.parse(personalityMood);
      } catch (e) {
        parsedPersonalityMood = {};
      }
    }

    const mood = debugMood || parsedPersonalityMood || { valence: 0, arousal: 0, dominance: 0 };
    const memoryActive = ((displayDebug?.memoryInjected || []).length + (displayDebug?.userMemoryRetrieved || []).length) > 0;
    const intentActive = Boolean(displayDebug?.goal?.goal);
    const identityActive = Boolean(displayDebug?.flags?.reconditioned);

    return {
      valence: Number(mood?.valence || 0),
      arousal: Number(mood?.arousal || 0),
      memoryActive,
      intentActive,
      identityActive,
    };
  }, [displayDebug, liveSteppedMood, personality?.moodState]);

  const avatarMood = useMemo(() => {
    const debugMood = liveSteppedMood || displayDebug?.mood?.after;
    const personalityMood = personality?.moodState;

    // Parse personality.moodState if it's a JSON string
    let parsedPersonalityMood = personalityMood;
    if (typeof personalityMood === 'string') {
      try {
        parsedPersonalityMood = JSON.parse(personalityMood);
      } catch (e) {
        parsedPersonalityMood = {};
      }
    }

    return debugMood || parsedPersonalityMood || { valence: 0, arousal: 0, dominance: 0 };
  }, [displayDebug, liveSteppedMood, personality?.moodState]);

  const emotionSpectrum = useMemo(
    () => (usableServerEmotionFrame(liveServerFrame) ? liveServerFrame : interpretEmotionSpectrum(avatarMood)),
    [avatarMood, liveServerFrame],
  );

  const indicatorMood = useMemo(() => {
    if (!usableServerEmotionFrame(liveServerFrame)) {
      return avatarMood;
    }
    return {
      ...avatarMood,
      valence: Number(liveServerFrame.normalized.valence),
      arousal: Number(liveServerFrame.normalized.arousal),
      dominance: Number(liveServerFrame.normalized.dominance) || 0,
    };
  }, [avatarMood, liveServerFrame]);

  const emotionDriftPath = useMemo(() => {
    if (emotionDrift.length <= 1) {
      return "";
    }

    const width = 100;
    const height = 24;
    return emotionDrift
      .map((value, index) => {
        const x = (index / (emotionDrift.length - 1)) * width;
        const y = ((1 - (Number(value || 0) + 1) / 2) * (height - 2)) + 1;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  }, [emotionDrift]);

  // ── Neural activity: combines real brain heartbeat + phase signals ───────
  const [brainActivity, setBrainActivity] = useState(0);
  const prevActivityRef = useRef(0);
  const [activitySpike, setActivitySpike] = useState(false);
  const spikeTimerRef = useRef(null);

  const handleBrainActivity = useCallback((activity) => {
    setBrainActivity(activity);
  }, []);

  const neuralActivity = useMemo(() => {
    const arousalBase = Math.min(0.4, Math.abs(neuralSignal.arousal) * 0.4);
    const phaseBoost = ["intent", "generation", "reply", "memory", "memory-write", "user-memory-write", "prompt", "token"].includes(livePhase) ? 0.55 : 0;
    const memBoost = neuralSignal.memoryActive ? 0.2 : 0;
    const intentBoost = neuralSignal.intentActive ? 0.18 : 0;
    return Math.min(1, Math.max(brainActivity, arousalBase + phaseBoost + memBoost + intentBoost));
  }, [brainActivity, livePhase, neuralSignal]);

  // Spike detection — fires a 400ms flash when activity jumps sharply
  useEffect(() => {
    const delta = neuralActivity - prevActivityRef.current;
    prevActivityRef.current = neuralActivity;
    if (delta > 0.25) {
      setActivitySpike(true);
      if (spikeTimerRef.current) clearTimeout(spikeTimerRef.current);
      spikeTimerRef.current = window.setTimeout(() => setActivitySpike(false), 400);
    }
    return () => { if (spikeTimerRef.current) clearTimeout(spikeTimerRef.current); };
  }, [neuralActivity]);

  // Pre-response micro-animation state — fires just before text appears
  const [preResponseState, setPreResponseState] = useState(null);
  const preResponseTimerRef = useRef(null);
  useEffect(() => {
    if (livePhase === "intent" || livePhase === "generation") {
      setPreResponseState("thinking");
      if (preResponseTimerRef.current) clearTimeout(preResponseTimerRef.current);
      preResponseTimerRef.current = window.setTimeout(() => setPreResponseState(null), 400);
    }
    return () => { if (preResponseTimerRef.current) clearTimeout(preResponseTimerRef.current); };
  }, [livePhase]);

  // Mood CSS variables — whole UI breathes with personality emotion
  useEffect(() => {
    const arousal = Number(indicatorMood.arousal || 0);
    const valence = Number(indicatorMood.valence || 0);
    document.documentElement.style.setProperty("--mood-glow", `${(0.2 + Math.abs(arousal) * 0.5).toFixed(3)}`);
    document.documentElement.style.setProperty("--mood-hue", `${Math.round(180 + valence * 60)}`);
    document.documentElement.style.setProperty("--mood-valence", valence.toFixed(3));
  }, [indicatorMood.arousal, indicatorMood.valence]);

  // Reply pulse — micro-trigger on new messages arriving
  useEffect(() => {
    if (messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (last?.role === "assistant") {
      setActivitySpike(true);
      if (spikeTimerRef.current) clearTimeout(spikeTimerRef.current);
      spikeTimerRef.current = window.setTimeout(() => setActivitySpike(false), 400);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length]);

  const savedVoiceSignature = personality
    ? `${personality.id}:${JSON.stringify(personality.voiceProfile || {})}`
    : "";

  useEffect(() => {
    if (!personality) {
      return;
    }

    const nextEngine = normalizeVoiceEngineForDebug(personality.voiceProfile?.engine || "auto");

    setVoiceProfile({
      enabled: personality.voiceProfile?.enabled !== false,
      autoplay: Boolean(personality.voiceProfile?.autoplay),
      engine: nextEngine,
      pitch: Number(personality.voiceProfile?.pitch) || 1,
      rate: Number(personality.voiceProfile?.rate) || 1,
      preferredVoice:
        personality.voiceProfile?.preferredVoice || personality.voiceProfile?.providerVoice || "alloy",
      providerVoice:
        personality.voiceProfile?.providerVoice || personality.voiceProfile?.preferredVoice || "alloy",
      kokoroVoice: personality.voiceProfile?.kokoroVoice || "af_heart",
      elevenLabsVoiceId: personality.voiceProfile?.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM",
      elevenLabsModel: personality.voiceProfile?.elevenLabsModel || "eleven_multilingual_v2",
      providerModel: personality.voiceProfile?.providerModel || "gpt-4o-mini-tts",
      cartesiaVoiceId: personality.voiceProfile?.cartesiaVoiceId || "",
      cartesiaModel: personality.voiceProfile?.cartesiaModel || "sonic-3",
      fishReferenceId: String(personality.voiceProfile?.fishReferenceId || "").trim(),
      fishModel: String(personality.voiceProfile?.fishModel || "").trim(),
      sfxVolume: Number(personality.voiceProfile?.sfxVolume ?? 1.0),
      piperModelPath: personality.voiceProfile?.piperModelPath || "",
      piperSpeaker: personality.voiceProfile?.piperSpeaker ?? null,
    });
  }, [personality?.id, savedVoiceSignature]);

  useEffect(() => {
    const sessionPersonalityId = String(streamAutoplaySessionRef.current || "").split(":")[0];
    const streamOwnsThisReply = streamAutoplayUsedRef.current
      && sessionPersonalityId !== ""
      && sessionPersonalityId === String(personality?.id ?? "");

    setActivePersonalityEvents([]);
    // Finishing the reply changes the saved message. That must not cancel
    // clips already queued while the text was typing, or wipe the provider
    // badge back to the dropdown while those clips are still playing.
    if (!streamOwnsThisReply) {
      setVoiceTelemetry(null);
      streamAutoplaySessionRef.current = null;
      clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
      autoplayAssistantBaselineRef.current = assistantMessageCount;
      lastGeneratedRef.current = `${personality?.id || "none"}:${latestAssistantSpeechText}`;
    }
    setCurrentAudioIsCached(false);
    if (personalityEventsTimerRef.current) {
      window.clearTimeout(personalityEventsTimerRef.current);
    }
    setEmotionDrift([]);
    prevZoneKeyRef.current = "";
  }, [assistantMessageCount, latestAssistantSpeechText, personality?.id]);

  useEffect(() => {
    if (!voiceProfile.autoplay && !isLiveCallActive) {
      return;
    }

    // Arming autoplay should not immediately replay the latest historical assistant
    // response just because the tab/component became active.
    autoplayAssistantBaselineRef.current = assistantMessageCount;
    lastGeneratedRef.current = `${personality?.id || "none"}:${latestAssistantSpeechText}`;
  }, [isLiveCallActive, voiceProfile.autoplay, assistantMessageCount, latestAssistantSpeechText, personality?.id]);

  useEffect(() => {
    const nextValence = Number(avatarMood?.valence || 0);
    setEmotionDrift((current) => {
      const appended = [...current, Math.max(-1, Math.min(1, nextValence))];
      return appended.slice(-28);
    });
  }, [avatarMood?.valence]);

  useEffect(() => {
    const currentZoneKey = String(emotionSpectrum?.zone?.key || "");
    if (!currentZoneKey) {
      return;
    }

    if (!prevZoneKeyRef.current) {
      prevZoneKeyRef.current = currentZoneKey;
      return;
    }

    if (prevZoneKeyRef.current !== currentZoneKey) {
      setZoneShiftActive(true);
      if (zoneShiftTimerRef.current) {
        window.clearTimeout(zoneShiftTimerRef.current);
      }
      zoneShiftTimerRef.current = window.setTimeout(() => {
        setZoneShiftActive(false);
      }, 540);
      prevZoneKeyRef.current = currentZoneKey;
    }
  }, [emotionSpectrum?.zone?.key]);

  // Show structured personality events from telemetry, coalesce duplicates, and auto-dismiss.
  useEffect(() => {
    const events = Array.isArray(voiceTelemetry?.personalityEvents)
      ? voiceTelemetry.personalityEvents
      : [];

    const nowMs = Date.now();
    const normalizedEvents = coalescePersonalityEvents(events, nowMs);

    if (normalizedEvents.length === 0) {
      setActivePersonalityEvents((current) => {
        const pruned = current.filter((event) => nowMs - Number(event?.lastSeenMs || 0) < 7000);
        return pruned;
      });
      return;
    }

    setActivePersonalityEvents((current) => {
      const merged = new Map();

      for (const event of current) {
        if (nowMs - Number(event?.lastSeenMs || 0) < 7000) {
          merged.set(event.key, event);
        }
      }

      for (const event of normalizedEvents) {
        const existing = merged.get(event.key);
        if (existing) {
          merged.set(event.key, {
            ...existing,
            count: Number(existing.count || 1) + Number(event.count || 1),
            lastSeenMs: nowMs,
            // Keep latest payload text/tag for display if it changed casing.
            text: event.text || existing.text,
            tag: event.tag || existing.tag,
          });
        } else {
          merged.set(event.key, event);
        }
      }

      return Array.from(merged.values())
        .sort((a, b) => Number(b.lastSeenMs || 0) - Number(a.lastSeenMs || 0))
        .slice(0, 4);
    });

    if (personalityEventsTimerRef.current) {
      window.clearTimeout(personalityEventsTimerRef.current);
    }
    personalityEventsTimerRef.current = window.setTimeout(() => {
      const cutoff = Date.now() - 7000;
      setActivePersonalityEvents((current) =>
        current.filter((event) => Number(event?.lastSeenMs || 0) >= cutoff),
      );
    }, 7000);
  }, [voiceTelemetry?.personalityEvents]);

  useEffect(() => {
    const node = reactorRef.current;
    if (!node) return undefined;
    if (!isAudioPlaying || !isLiveCallActive) {
      node.style.setProperty("--reactor-level", "0");
      return undefined;
    }
    // The ring is a DOM variable. Putting this pulse in React state re-rendered
    // the chat and the neural map for the whole Fish clip, and Chrome killed the tab.
    const id = window.setInterval(() => {
      const t = performance.now() / 1000;
      const pulseA = Math.abs(Math.sin(t * 17.5));
      const pulseB = Math.abs(Math.sin(t * 39.2 + 0.85));
      const pulseC = Math.abs(Math.sin(t * 6.8 + 0.23));
      const combined = Math.min(1, 0.2 + pulseA * 0.45 + pulseB * 0.25 + pulseC * 0.1);
      node.style.setProperty("--reactor-level", combined.toFixed(3));
    }, 42);
    return () => window.clearInterval(id);
  }, [isAudioPlaying, isLiveCallActive]);

  useEffect(() => {
    if (!personality) {
      return;
    }

    // A live call plays on its own graph. Chat autoplay must not start a second clip.
    if (phonePlaybackAdapterRef.current?.isPlaying()) {
      return;
    }

    const sessionKey = `${personality.id}:${messages.length}`;
    const previousMessageKey = `${personality.id}:${Math.max(0, messages.length - 1)}`;
    const stamp = `${personality?.id || "none"}:${latestAssistantSpeechText}`;
    const decision = speechTurnDecision({
      autoplayEnabled: Boolean(voiceProfile.enabled && voiceProfile.autoplay),
      isSending,
      sessionKey,
      previousMessageKey,
      activeSessionKey: streamAutoplaySessionRef.current,
      stoppedSessionKey: streamStoppedSessionRef.current,
      streamUsed: streamAutoplayUsedRef.current,
      batchSpeech: streamBatchBaselineRef.current !== null,
      batchBaselineCount: streamBatchBaselineRef.current,
      hasLatestAssistantMessage: Boolean(latestAssistantMessage),
      assistantMessageCount,
      baselineCount: autoplayAssistantBaselineRef.current,
      latestIsLive: Boolean(latestAssistantMessage?.live),
      alreadyStamped: lastGeneratedRef.current === stamp,
    });

    if (
      decision.action === "idle"
      || decision.action === "hold-stop"
      || decision.action === "ignore-unrelated"
      || decision.action === "wait-for-full-text"
    ) {
      return;
    }

    if (decision.action === "replace-turn") {
      const audioElement = audioRef.current;
      if (audioElement instanceof HTMLAudioElement) {
        audioElement.pause();
      }
      streamStoppedSessionRef.current = null;
      streamAutoplaySessionRef.current = sessionKey;
      clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
      if (String(voiceProfile.engine || "").toLowerCase() === "fish") {
        streamBatchBaselineRef.current = assistantMessageCount;
        streamAutoplayUsedRef.current = true;
      }
    }

    if (decision.action === "replace-turn" || decision.action === "enqueue-new-sentences") {
      if (streamBatchBaselineRef.current !== null) return;
      const speechChunks = collectTwoSentenceSpeech(liveReply || "", { includeTrailing: false });
      if (speechChunks.length < streamSentenceCursorRef.current) {
        const audioElement = audioRef.current;
        if (audioElement instanceof HTMLAudioElement) {
          audioElement.pause();
        }
        clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
        streamAutoplaySessionRef.current = sessionKey;
      }

      const generation = speechSessionRef.current.generation;
      for (let index = streamSentenceCursorRef.current; index < speechChunks.length; index += 1) {
        const speechChunk = normalizeSpeechChunk(speechChunks[index]);
        if (!speechChunk) {
          continue;
        }

        const record = submitSentence(speechSessionRef.current, generation, {
          text: speechChunk,
          key: `${sessionKey}:${index}:${speechChunk}`,
          segmentIndex: index,
        });
        if (record) streamAutoplayUsedRef.current = true;
      }

      streamSentenceCursorRef.current = Math.max(streamSentenceCursorRef.current, speechChunks.length);

      if (speechSessionRef.current.pendingIds.length > 0) {
        void processStreamingSentenceQueue();
      }
      return;
    }

    // The saved message bumps messages.length on the same render the text
    // finishes. Keep clips that already finished and queue only the lines
    // that never reached the end of playback.
    if (decision.action === "reconcile") {
      const generation = speechSessionRef.current.generation;
      const finalSpeechChunks = String(voiceProfile.engine || "").toLowerCase() === "fish"
        ? collectFishSpeechPieces(latestAssistantSpeechText)
        : collectTwoSentenceSpeech(latestAssistantSpeechText);
      const plan = reconcileFinalSpeech(
        speechSessionRef.current,
        generation,
        finalSpeechChunks,
      );
      if (plan.enqueued.length > 0 || speechSessionRef.current.pendingIds.length > 0) {
        void processStreamingSentenceQueue();
      }
      if (!streamPlaybackActiveRef.current && speechSessionRef.current.readyIds.length > 0) {
        playNextQueuedStreamAudio({ silentAutoplayBlock: true });
      }
      return;
    }

    if (decision.action !== "speak-full-text") {
      return;
    }

    // A short reply stays one clip. Fish speaks a long answer as pieces of
    // about 480 characters. Other engines stay in sentence pairs.
    clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
    streamAutoplayUsedRef.current = false;
    void generateAudio(latestAssistantSpeechText, { silentAutoplayBlock: true });
    lastGeneratedRef.current = stamp;
  }, [
    isSending,
    liveReply,
    latestAssistantMessage,
    latestAssistantSpeechText,
    assistantMessageCount,
    messages.length,
    personality?.id,
    voiceProfile.autoplay,
    voiceProfile.enabled,
    voiceProfile.engine,
  ]);

  useEffect(() => {
    const debugMood = latestAssistantDebug?.mood?.after;
    const personalityMood = personality?.moodState;

    // Parse personality.moodState if it's a JSON string
    let parsedPersonalityMood = personalityMood;
    if (typeof personalityMood === 'string') {
      try {
        parsedPersonalityMood = JSON.parse(personalityMood);
      } catch (e) {
        parsedPersonalityMood = {};
      }
    }

    const valence = Number(debugMood?.valence ?? parsedPersonalityMood?.valence ?? 0);
    const canNarrate =
      activeMode === "kids" &&
      Boolean(neuralProfile?.voiceNarrationEnabled) &&
      !prefersReducedMotion &&
      !(voiceProfile.enabled && (voiceProfile.autoplay || isLiveCallActive)) &&
      latestAssistantMessage &&
      valence > 0.35 &&
      typeof window !== "undefined" &&
      "speechSynthesis" in window;

    if (!canNarrate) {
      return;
    }

    const narrationStamp = `${personality?.id || "none"}:${latestAssistantSpeechText}:${valence.toFixed(2)}`;
    if (lastNarrationRef.current === narrationStamp) {
      return;
    }

    const utterance = new SpeechSynthesisUtterance(
      "My brain is lighting up because I'm happy about our story!",
    );
    utterance.rate = 1;
    utterance.pitch = 1.1;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    lastNarrationRef.current = narrationStamp;

    return () => {
      window.speechSynthesis.cancel();
    };
  }, [
    activeMode,
    latestAssistantDebug,
    latestAssistantMessage,
    latestAssistantSpeechText,
    neuralProfile?.voiceNarrationEnabled,
    personality?.id,
    personality?.moodState?.valence,
    prefersReducedMotion,
    isLiveCallActive,
    voiceProfile.autoplay,
    voiceProfile.enabled,
  ]);

  useEffect(() => {
    const messageList = messageListRef.current;
    if (!messageList) {
      return;
    }

    messageList.scrollTop = messageList.scrollHeight;
    shouldAutoScrollRef.current = true;
  }, [personality?.id]);

  useEffect(() => {
    const messageList = messageListRef.current;
    if (!messageList || !shouldAutoScrollRef.current) {
      return;
    }

    messageList.scrollTop = messageList.scrollHeight;
  }, [renderedMessages, liveReply, liveSeq]);

  function handleMessageListScroll(event) {
    const target = event.currentTarget;
    const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 48;
  }

  function updateVoiceField(name, value) {
    setVoiceProfile((current) => ({
      ...current,
      [name]: value,
    }));
  }

  function attachFishReferenceId(rawValue) {
    const nextId = String(rawValue ?? "").trim();
    const savedId = String(personality?.voiceProfile?.fishReferenceId || "").trim();
    if (nextId === savedId || !personality) {
      return;
    }
    const stored = personality.voiceProfile && typeof personality.voiceProfile === "object"
      ? personality.voiceProfile
      : {};
    void onSaveVoiceProfile({
      ...stored,
      fishReferenceId: nextId,
      fishModel: String(stored.fishModel || "").trim(),
    });
  }

  function handleQuickPiperVoiceChange(nextPath) {
    const nextVoice = piperVoices.find((voice) => voice.path === nextPath);
    if (!nextVoice) {
      updateVoiceField("piperModelPath", nextPath);
      return;
    }
    const presentation = piperPresentation(nextVoice);
    setVoiceProfile((current) => ({
      ...current,
      piperModelPath: nextVoice.path,
      providerVoice: nextVoice.id,
      preferredVoice: nextVoice.id,
      piperSpeaker: null,
    }));
    setPiperVoiceNote(
      presentation
        ? `${nextVoice.label} is the Piper model that will speak. Save Quick Voice to keep it.`
        : "Piper uses the model picked here. Save Quick Voice to keep it.",
    );
  }

  function clearStreamingAutoplayQueues({ revokeQueuedAudio = true } = {}) {
    if (ttsRequestAbortRef.current) {
      ttsRequestAbortRef.current.abort();
      ttsRequestAbortRef.current = null;
    }
    replaceGeneration(speechSessionRef.current);
    playbackTicketRef.current = null;
    pendingClipPlayRef.current = null;
    clipAdvanceUrlRef.current = "";
    clearSentencePlaylist();
    streamSentenceCursorRef.current = 0;
    streamAutoplayUsedRef.current = false;
    streamBatchBaselineRef.current = null;
    streamPlaybackActiveRef.current = false;
    streamEngineOverrideRef.current = null;

    if (revokeQueuedAudio) {
      for (const item of speechAudioByIdRef.current.values()) {
        if (item?.url) {
          URL.revokeObjectURL(item.url);
        }
      }
    }

    speechAudioByIdRef.current.clear();
    sfxPlayQueueRef.current = [];
  }

  function clearActiveSfxPlayback() {
    for (const timeoutId of activeSfxTimeoutsRef.current) {
      window.clearTimeout(timeoutId);
    }
    activeSfxTimeoutsRef.current = [];

    for (const player of activeSfxPlayersRef.current) {
      try {
        player.pause();
      } catch {
        /* ignore */
      }
    }
    activeSfxPlayersRef.current = [];

    // Reset pause counter; caller of queue should have resumed if necessary
    activeSfxInterruptCountRef.current = 0;

    clearSfxClock();
    sfxArmedRef.current = false;
    sfxScheduleRef.current = [];
    sfxAfterRef.current = [];
    sfxPlayQueueRef.current = [];
    lastTimeRef.current = 0;
    lastCheckTimeRef.current = 0;
    if (sfxCheckerRef.current && audioRef.current) {
      audioRef.current.removeEventListener('timeupdate', sfxCheckerRef.current);
      sfxCheckerRef.current = null;
    }
  }

  function computeSfxDelayMs(event, index, audioElement = null) {
    const explicitMs = Number(event?.ms);
    if (Number.isFinite(explicitMs) && explicitMs >= 0) {
      return Math.round(explicitMs);
    }

    const position = String(event?.position || "inline").trim().toLowerCase();
    const progress = Number(event?.progress);
    const audioDurationSec = Number(audioElement?.duration);
    const hasDuration = Number.isFinite(audioDurationSec) && audioDurationSec > 0;

    if (Number.isFinite(progress) && progress >= 0 && progress <= 1 && hasDuration) {
      // Keep a little tail room so a late cue doesn't collide with the end event.
      const durationMs = Math.max(0, Math.round(audioDurationSec * 1000) - 180);
      return Math.max(0, Math.round(progress * durationMs));
    }

    if (position === "before") {
      return 0;
    }
    if (position === "throughout") {
      const sentenceIndex = Number(event?.sentenceIndex ?? event?.wordIndex);
      if (Number.isFinite(sentenceIndex) && sentenceIndex >= 0) {
        return Math.round(450 + (sentenceIndex * 900));
      }
      return 420 + (index * 820);
    }
    if (position === "after") {
      return -1;
    }
    return 140 + (index * 180);
  }

  // SFX_TRIGGERS + buildSfxPlayQueue adapted from the clean controller sketch.
  // Prefers backend-provided sfxTimeline (with progress/position from buildSpeechPacket).
  // Produces an ordered queue of speak + sfx actions for the full text.
  // The actual playback still uses the single full stripped TTS audio + timed inserts
  // (master clock) + pause/resume during SFX. The queue gives us explicit structure,
  // debug visibility, and a path for future segmented playback if desired.
  const SFX_TRIGGERS = {
    burp: ['burp', 'burped', 'belch', '*burp*', 'braap', 'urrrp', 'long_burp'],
    giggle: ['giggle', 'giggles', '*giggle*'],
    chuckle: ['chuckle', '*chuckle*'],
    yawn: ['yawn', '*yawn*'],
    gasp: ['gasp', '*gasp*'],
    sigh: ['sigh', '*sigh*'],
    cough: ['cough', '*cough*'],
    hiccup: ['hiccup', '*hiccup*'],
    // extend from persona.vocalMannerisms.sfxTags at call time if needed
  };

  function buildSfxPlayQueue(fullText, sfxTimeline = [], personaSfxMap = {}) {
    let text = String(fullText || "").trim();
    const queue = [];
    let lastIndex = 0;

    const allowedTags = getPersonaSfxTags(personaSfxMap);
    const allowed = new Set(allowedTags);
    const triggers = Object.fromEntries(
      Object.entries(SFX_TRIGGERS).filter(([tag]) => allowed.has(tag)),
    );
    const extra = allowedTags;
    extra.forEach((t) => {
      const k = String(t || '').trim().toLowerCase();
      if (k && !triggers[k]) triggers[k] = [k];
    });

    const events = Array.isArray(sfxTimeline) && sfxTimeline.length > 0
      ? sfxTimeline.filter((event) => isPersonaSfxAllowed(event?.tag || event?.trigger, allowedTags)).sort((a, b) => {
          const pa = Number(a.progress ?? (a.ms != null ? a.ms / 1000 / 30 : 0)); // rough
          const pb = Number(b.progress ?? (b.ms != null ? b.ms / 1000 / 30 : 0));
          return pa - pb;
        })
      : [];

    if (events.length > 0) {
      // Preferred: backend timeline (progress or ms/position from speechDirector + ttsService)
      for (const evt of events) {
        const tag = String(evt.tag || evt.trigger || '').trim().toLowerCase();
        if (!tag) continue;

        // Approximate char cut using progress if present (progress is relative to original text length)
        let cutAt = lastIndex;
        const prog = Number(evt.progress);
        if (Number.isFinite(prog) && prog > 0 && text.length > 0) {
          cutAt = Math.max(lastIndex, Math.floor(prog * text.length));
        } else if (evt.ms != null) {
          // very rough char estimate; progress is better
          cutAt = lastIndex;
        }

        const before = text.substring(lastIndex, cutAt).trim();
        if (before) {
          queue.push({ type: 'speak', text: before });
        }

        queue.push({
          type: 'sfx',
          tag,
          variant: evt.variant || (tag === 'burp' ? getRandomBurpVariant() : 'default'),
          event: evt,
          position: evt.position || 'inline'
        });

        lastIndex = Math.max(lastIndex, cutAt);
      }

      const remaining = text.substring(lastIndex).trim();
      if (remaining) queue.push({ type: 'speak', text: remaining });
    } else {
      // Fallback: client-side regex on triggers (for legacy or no timeline)
      const allTriggers = Object.keys(triggers).flatMap(k => triggers[k]);
      const triggerRegex = new RegExp(
        `\\b(${allTriggers.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
        'gi'
      );

      let match;
      while ((match = triggerRegex.exec(text)) !== null) {
        const triggerWord = match[0].toLowerCase();
        const before = text.substring(lastIndex, match.index).trim();
        if (before) {
          queue.push({ type: 'speak', text: before });
        }

        // map word to tag
        let sfxTag = Object.keys(SFX_TRIGGERS).find(key =>
          SFX_TRIGGERS[key].some(t => triggerWord.includes(t.replace(/[*]/g, '')))
        );
        sfxTag = sfxTag && allowed.has(sfxTag) ? sfxTag : (extra.find((tag) => triggerWord === tag) || "");
        if (!sfxTag || !isPersonaSfxAllowed(sfxTag, allowedTags)) {
          lastIndex = match.index + match[0].length;
          continue;
        }

        queue.push({
          type: 'sfx',
          tag: sfxTag,
          variant: sfxTag === 'burp' ? getRandomBurpVariant() : 'default'
        });

        lastIndex = match.index + match[0].length;
      }

      const remaining = text.substring(lastIndex).trim();
      if (remaining) queue.push({ type: 'speak', text: remaining });
    }

    return queue;
  }

  function getRandomBurpVariant() {
    const variants = ['burp', 'braap', 'urrrp', 'long_burp'];
    return variants[Math.floor(Math.random() * variants.length)];
  }

  function playSfxTag(tag, mainAudio = null, event = null) {
    if (SFX_TEMPORARILY_DISABLED) return;
    const normalized = String(tag || "").trim().toLowerCase();
    if (!normalized) {
      return;
    }

    // Robust mapping from logical tag (may be "burp", "long_burp", "longburp", "braap" etc.)
    // to actual cached sound file. This prevents 404s for variant spellings (e.g. longburp vs long_burp).
    let soundTag = normalized;
    if (normalized.includes('burp') || normalized.includes('long') || normalized === 'braap' || normalized === 'urrrp') {
      if (normalized.includes('long') || normalized === 'longburp' || normalized === 'long_burp') {
        soundTag = 'long_burp';
      } else if (normalized.includes('braa') || normalized === 'braap') {
        soundTag = 'braap';
      } else if (normalized.includes('urr') || normalized === 'urrrp') {
        soundTag = 'urrrp';
      } else {
        // plain "burp" (or unknown burp variant) → randomize the actual sound for variety
        soundTag = getRandomBurpVariant();
      }
    }

    // Use non-/api route to avoid Vite /api rewrite pitfalls in dev.
    const player = new Audio(`/sfx/audio/${encodeURIComponent(soundTag)}?v=20261207`);
    player.preload = "auto";
    player.volume = Math.max(0, Math.min(1, Number(voiceProfile.sfxVolume ?? 1.0)));
    player.addEventListener("error", (e) => {
      // Load/decode failure (e.g. 404 from missing proxy or uncached file)
      const displayTag = normalized === soundTag ? normalized : `${normalized} (using ${soundTag})`;
      onStatus?.({
        type: "error",
        message: `SFX '${displayTag}' failed to load. Ensure backend/sfx-cache/${soundTag}.mp3 exists and Vite proxy for /sfx is active (restart dev server).`,
      });
      console.warn("[SFX] load error for", normalized, e);
    });
    activeSfxPlayersRef.current.push(player);

    const position = event ? String(event.position || "").toLowerCase() : "";
    const isDuringSpeech = shouldInterruptSpeechForSfx(event);

    let didPause = false;

    const startInterrupt = () => {
      if (isDuringSpeech && mainAudio instanceof HTMLAudioElement) {
        if (activeSfxInterruptCountRef.current === 0) {
          if (!mainAudio.paused) {
            mainAudio.pause();
            didPause = true;
          }
        }
        activeSfxInterruptCountRef.current++;
      }
    };

    const endInterrupt = () => {
      if (didPause && mainAudio instanceof HTMLAudioElement) {
        activeSfxInterruptCountRef.current = Math.max(0, activeSfxInterruptCountRef.current - 1);
        if (activeSfxInterruptCountRef.current === 0 && !mainAudio.ended) {
          // A rejected resume leaves the rest of the line unspoken.
          const resume = () => {
            mainAudio.play().catch(() => {
              window.setTimeout(() => {
                if (mainAudio.paused && !mainAudio.ended && activeSfxInterruptCountRef.current === 0) {
                  mainAudio.play().catch(() => {});
                }
              }, 0);
            });
          };
          resume();
        }
      }
      // cleanup player ref
      const idx = activeSfxPlayersRef.current.indexOf(player);
      if (idx >= 0) activeSfxPlayersRef.current.splice(idx, 1);
    };

    // Pause speech at the marker, leave the requested beat, then play the SFX.
    startInterrupt();

    player.addEventListener("ended", endInterrupt);
    player.addEventListener("error", endInterrupt);

    const startPlayer = () => {
      const pauseTimer = player.__voxisPauseTimer;
      if (pauseTimer != null) {
        window.clearTimeout(pauseTimer);
        activeSfxTimeoutsRef.current = activeSfxTimeoutsRef.current.filter((id) => id !== pauseTimer);
        player.__voxisPauseTimer = null;
      }
      void player.play().catch((err) => {
        // Often "NotAllowedError" due to browser autoplay policy.
        // Not a hard failure; SFX are non-critical.
        const isBlocked = err && (err.name === "NotAllowedError" || /play|gesture|interact/i.test(err.message || ""));
        if (isBlocked) {
          onStatus?.({
            type: "info",
            message: `SFX sounds temporarily blocked by browser. Click anywhere or send another message to enable audio effects.`,
          });
        } else {
          onStatus?.({
            type: "error",
            message: `SFX '${normalized}' playback failed in the browser.`,
          });
        }
        console.warn("[SFX] play() rejected for", normalized, err);
        endInterrupt();
      });
    };
    const pauseBeforeMs = sfxPauseBeforeMs(event);
    if (pauseBeforeMs > 0) {
      const pauseTimer = window.setTimeout(startPlayer, pauseBeforeMs);
      player.__voxisPauseTimer = pauseTimer;
      activeSfxTimeoutsRef.current.push(pauseTimer);
    } else {
      startPlayer();
    }
  }

  function queueSfxTimelinePlayback(timeline, audioElement = null) {
    clearActiveSfxPlayback();
    pendingAfterSfxTagsRef.current = [];

    const events = Array.isArray(timeline) ? timeline : [];
    events.forEach((event, index) => {
      const tag = String(event?.tag || "").trim().toLowerCase();
      if (!tag) {
        return;
      }

      const delayMs = computeSfxDelayMs(event, index, audioElement);
      if (delayMs < 0) {
        pendingAfterSfxTagsRef.current.push(tag);
        return;
      }

      const timeoutId = window.setTimeout(() => {
        playSfxTag(tag, audioElement, event);
        activeSfxTimeoutsRef.current = activeSfxTimeoutsRef.current.filter((id) => id !== timeoutId);
      }, delayMs);
      activeSfxTimeoutsRef.current.push(timeoutId);
    });
  }

  function triggerSfxForCurrentPlayback(audioElement) {
    // Fallback trigger (used in streaming and some paths).
    // For the main controls audio player we now prefer the precompute + onPlay schedule
    // to avoid SFX firing before the user actually hits play.
    if (!(audioElement instanceof HTMLAudioElement)) {
      return;
    }

    const sourceKey = String(audioElement.currentSrc || audioElement.src || "");
    if (!sourceKey) {
      return;
    }

    if (lastSfxPlaybackKeyRef.current === sourceKey) {
      return;
    }

    lastSfxPlaybackKeyRef.current = sourceKey;
    queueSfxTimelinePlayback(pendingSfxTimelineRef.current, audioElement);
  }

  function getStreamQueueDepth() {
    const session = speechSessionRef.current;
    return session.pendingIds.length + session.awaitingIds.length + session.readyIds.length;
  }

  async function requestSpeechAudio(text, controller, meta = {}) {
    if (new URLSearchParams(window.location.search).get("debug") === "audio") {
      console.info("[VOXIS AUDIO] TTS input", { engine: voiceProfile.engine, segmentIndex: Number(meta?.segmentIndex ?? -1), streamingSegment: Boolean(meta?.streamingSegment), chars: String(text || "").length, prefix: String(text || "").slice(0, 180) });
    }
    const requestStartedAt = performance.now();
    const effectiveProfile = meta?.voiceProfileOverride
      ? { ...voiceProfile, ...meta.voiceProfileOverride }
      : voiceProfile;
    await ensureTtsPlaybackCache();
    const cachedEntry = readReusableTtsClip(personality.id, text, effectiveProfile, personality);
    const audioDebugEnabled = new URLSearchParams(window.location.search).get("debug") === "audio";
    if (audioDebugEnabled) console.info("[VOXIS AUDIO] TTS cache", { personalityId: personality.id, engine: effectiveProfile.engine, result: cachedEntry?.blob instanceof Blob ? "hit" : "miss", chars: String(text || "").length });
    if (cachedEntry?.blob instanceof Blob) {
      const cachedBlob = await playableAudioBlob(cachedEntry.blob);
      return {
        url: URL.createObjectURL(cachedBlob),
        telemetry: cachedEntry.telemetry || null,
        sfxTimeline: Array.isArray(cachedEntry.sfxTimeline) ? cachedEntry.sfxTimeline : [],
        fromCache: true,
      };
    }
    const response = await authFetch(`/personality/${personality.id}/tts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        text,
        chatReply: true,
        voiceProfile: {
          ...effectiveProfile,
          // Merge emotion-graph voice adjustments so Cartesia receives speed/emotion controls
          voiceAdjustments: pendingVoiceAdjustmentsRef.current || undefined,
          singingActive: pendingSingingActiveRef.current || false,
        },
      }),
    });

    if (!response.ok) {
      const payload = await readApiResponsePayload(response);
      const baseError = getApiErrorMessage(
        response,
        payload,
        "Failed to generate speech.",
      );

      const isHtmlErrorPage =
        payload && typeof payload === "object" && typeof payload.rawText === "string"
          ? /^\s*</.test(payload.rawText)
          : false;

      let ttsHealthSnapshot = null;
      if (isHtmlErrorPage && Number(response.status) === 502) {
        ttsHealthSnapshot = await fetchTtsHealthSnapshot(authFetch);
      }

      const provider = String(payload?.details?.provider || "").trim().toLowerCase();
      const providerCode = String(payload?.details?.providerCode || "").trim().toLowerCase();
      const providerStatus = Number(payload?.details?.providerStatus || 0);

      const suffix = provider
        ? ` [provider=${provider}${providerCode ? ` code=${providerCode}` : ""}${providerStatus ? ` status=${providerStatus}` : ""}]`
        : "";
      const error = new Error(`${baseError}${suffix}`.trim());
      error.ttsProvider = provider;
      error.ttsProviderCode = providerCode;
      error.ttsProviderStatus = providerStatus;
      error.httpStatus = Number(response.status || 0);
      error.isHtmlErrorPage = isHtmlErrorPage;
      error.ttsHealthSnapshot = ttsHealthSnapshot;
      throw error;
    }

    if (audioDebugEnabled) {
      const decodeDebugHeader = (name) => {
        const value = response.headers.get(name);
        if (!value) return "";
        try { return decodeURIComponent(value); } catch { return value; }
      };
      console.info("[VOXIS AUDIO] TTS provider-bound text", {
        personalityId: personality.id,
        personalityName: personality.name || personality.displayName || "",
        requestedEngine: effectiveProfile.engine,
        actualEngine: response.headers.get("X-Voxis-Tts-Engine") || "",
        directedText: decodeDebugHeader("X-Voxis-Directed-Text"),
        synthesisText: decodeDebugHeader("X-Voxis-Synthesis-Text"),
        sfxTimeline: decodeDebugHeader("X-Voxis-Tts-Sfx-Timeline"),
      });
    }

    if (isSoproSentenceStream(response)) {
      const clips = [];
      try {
        await readSoproSentenceStream(response, {
          signal: controller.signal,
          onSentence: (event) => {
            const type = event.contentType || "audio/wav";
            const blob = new Blob([event.bytes], { type });
            const clip = {
              url: URL.createObjectURL(blob),
              pauseMs: Number(event.pauseMs || 0),
              index: Number(event.index || 0),
              text: String(event.text || ""),
              telemetry: event.telemetry || null,
              sfxTimeline: Array.isArray(event.sfxTimeline) ? event.sfxTimeline : [],
              engine: event.engine || "sopro",
              fromCache: false,
              sentenceStream: true,
            };
            clips.push(clip);
            if (clip.text) {
              rememberTtsClip(personality.id, clip.text, effectiveProfile, {
                blob,
                telemetry: clip.telemetry,
                sfxTimeline: clip.sfxTimeline,
              }, {
                retain: true,
                responseKey: meta?.responseKey,
                prosodyProfile: personality,
              });
            }
            meta?.onSentence?.(clip, clips);
          },
        });
      } catch (error) {
        if (clips.length > 0) {
          error.partialClips = clips;
        }
        throw error;
      }

      if (!clips.length) {
        throw new Error("Sopro returned no sentence audio.");
      }

      return {
        ...clips[0],
        clips,
        sentenceStream: true,
      };
    }

    const ttsTelemetryHeader = response.headers.get("X-Voxis-Tts-Telemetry");
    const engineHeader = String(response.headers.get("X-Voxis-Tts-Engine") || "").trim().toLowerCase();
    let parsedTelemetry = null;
    if (ttsTelemetryHeader) {
      try {
        parsedTelemetry = JSON.parse(decodeURIComponent(ttsTelemetryHeader));
      } catch {
        parsedTelemetry = null;
      }
    }

    const ttsSfxTimelineHeader = response.headers.get("X-Voxis-Tts-Sfx-Timeline");
    const ttsSfxHeader = response.headers.get("X-Voxis-Tts-Sfx");
    let parsedSfxTimeline = [];

    // Try new timeline header first, fall back to old header for backward compatibility
    if (ttsSfxTimelineHeader) {
      try {
        parsedSfxTimeline = JSON.parse(decodeURIComponent(ttsSfxTimelineHeader));
      } catch {
        parsedSfxTimeline = [];
      }
    } else if (ttsSfxHeader) {
      // Backward compatibility: convert old simple array to timeline format
      try {
        const oldSfx = JSON.parse(decodeURIComponent(ttsSfxHeader));
        if (Array.isArray(oldSfx)) {
          parsedSfxTimeline = oldSfx.map((tag, index) => ({ tag, position: "inline", ms: index * 100 }));
        }
      } catch {
        parsedSfxTimeline = [];
      }
    }

    const blob = await playableAudioBlob(await response.blob());
    const nextAudioUrl = URL.createObjectURL(blob);
    const requestMs = Math.round(performance.now() - requestStartedAt);

    if (Array.isArray(parsedSfxTimeline) && parsedSfxTimeline.length > 0) {
      onStatus?.({
        type: "info",
        message: `SFX timeline: ${parsedSfxTimeline.map((s) => s.tag).join(", ")}`,
      });
    }

    const telemetry = parsedTelemetry
      ? {
          ...parsedTelemetry,
          chosenEngine: parsedTelemetry.chosenEngine || engineHeader || undefined,
          requestMs,
          sentenceChars: String(text || "").length,
          segmentIndex: Number(meta?.segmentIndex ?? -1),
          queueDepthAtRequest: Number(meta?.queueDepthAtRequest ?? 0),
          streamingSegment: Boolean(meta?.streamingSegment),
        }
      : (engineHeader
        ? {
            chosenEngine: engineHeader,
            requestMs,
            sentenceChars: String(text || "").length,
            segmentIndex: Number(meta?.segmentIndex ?? -1),
            queueDepthAtRequest: Number(meta?.queueDepthAtRequest ?? 0),
            streamingSegment: Boolean(meta?.streamingSegment),
          }
        : parsedTelemetry);

    rememberTtsClip(personality.id, text, effectiveProfile, {
      blob,
      telemetry,
      sfxTimeline: parsedSfxTimeline,
    }, {
      // Last 3 responses per provider. Streamed sentences share one response
      // key so they do not push earlier replies out of the ring.
      prosodyProfile: personality,
      retain: true,
      responseKey: meta?.responseKey,
    });

    return {
      url: nextAudioUrl,
      telemetry,
      sfxTimeline: parsedSfxTimeline.length > 0 ? parsedSfxTimeline : undefined,
      fromCache: false,
    };
  }

  // Revoke after the element has left this clip. An immediate revoke fires
  // error on the swap and the playlist treats that as the new clip ending.
  function releaseClipUrlLater(url) {
    const clipUrl = String(url || "");
    if (!clipUrl.startsWith("blob:")) return;
    window.setTimeout(() => {
      if (audioUrlRef.current === clipUrl) return;
      try {
        URL.revokeObjectURL(clipUrl);
      } catch {
        // The queue clear already released this clip.
      }
    }, 2000);
  }

  function armClipPlayback(url, generation, { silentAutoplayBlock = false, ticketId = null } = {}) {
    const previousUrl = audioUrlRef.current;
    if (previousUrl && previousUrl !== url) {
      releaseClipUrlLater(previousUrl);
    }
    audioUrlRef.current = url;
    // Play runs in the audioUrl effect, after React commits src. Calling
    // play() in this turn restarts the clip that just ended.
    pendingClipPlayRef.current = {
      url,
      generation,
      silentAutoplayBlock,
      ticketId,
    };
    setAudioUrl(url);
  }

  function playNextQueuedStreamAudio({ silentAutoplayBlock = true } = {}) {
    const generation = speechSessionRef.current.generation;
    let nextId = speechSessionRef.current.readyIds[0];
    while (nextId != null && !speechAudioByIdRef.current.get(nextId)?.url) {
      speechSessionRef.current.readyIds.shift();
      nextId = speechSessionRef.current.readyIds[0];
    }
    const peeked = nextId == null ? null : speechAudioByIdRef.current.get(nextId);
    if (!peeked?.url) {
      streamPlaybackActiveRef.current = false;
      return;
    }

    const record = takeNextReady(speechSessionRef.current, generation);
    if (!record) {
      streamPlaybackActiveRef.current = false;
      return;
    }
    const nextItem = speechAudioByIdRef.current.get(record.id);
    if (!nextItem?.url) {
      playbackTicketRef.current = null;
      streamPlaybackActiveRef.current = false;
      return;
    }
    playbackTicketRef.current = { id: record.id, generation };
    if (new URLSearchParams(window.location.search).get("debug") === "audio") {
      console.info("[VOXIS AUDIO] queue selected", {
        id: record.id,
        segmentIndex: record.segmentIndex,
        chars: record.text.length,
        prefix: record.text.slice(0, 240),
      });
    }

    setCurrentAudioIsCached(!!nextItem.fromCache);

    streamPlaybackActiveRef.current = true;
    setVoiceTelemetry(nextItem.telemetry || null);

    if (nextItem.telemetry?.fallbackUsed) {
      const fallbackFrom = String(nextItem.telemetry.fallbackFrom || "primary engine");
      const chosenEngine = String(nextItem.telemetry.chosenEngine || "fallback engine");
      onStatus?.({
        type: "success",
        message: `TTS fallback active: ${fallbackFrom} failed, switched to ${chosenEngine}.`,
      });
    }

    // Ensure fresh SFX arming for this chunk (in case previous left armed=true)
    clearSfxClock();
    sfxArmedRef.current = false;
    sfxScheduleRef.current = [];
    sfxAfterRef.current = [];
    pendingAfterSfxTagsRef.current = [];
    sfxPlayQueueRef.current = [];
    lastSfxPlaybackKeyRef.current = "";
    lastTimeRef.current = 0;
    lastCheckTimeRef.current = 0;
    if (sfxCheckerRef.current && audioRef.current) {
      audioRef.current.removeEventListener('timeupdate', sfxCheckerRef.current);
      sfxCheckerRef.current = null;
    }

    const tl = Array.isArray(nextItem.sfxTimeline) ? nextItem.sfxTimeline : [];
    pendingSfxTimelineRef.current = tl;

    // Build queue for this chunk too (legacy streaming path)
    const playQueue = buildSfxPlayQueue('', tl, personality);
    sfxPlayQueueRef.current = playQueue;

    setLastMessageSfx(tl);
    armClipPlayback(nextItem.url, generation, {
      silentAutoplayBlock,
      ticketId: record.id,
    });
  }

  function noteStreamSynthesisFailure(generation, id, error) {
    const outcome = settleSynthesis(speechSessionRef.current, generation, id, false);
    if (outcome === "retry") {
      return;
    }
    if (outcome === "failed") {
      const recovered = requeueUnfinished(speechSessionRef.current, generation, id, { fromReconcile: true });
      if (recovered) {
        return;
      }
    }
    reportStreamSpeechError(error);
  }

  function reportStreamSpeechError(error) {
    if (!error || error?.name === "AbortError") {
      return;
    }
    const statusPayload = {
      type: "error",
      message: buildTtsErrorMessage(error),
    };
    if (Boolean(error?.isHtmlErrorPage) && Number(error?.httpStatus || 0) === 502) {
      statusPayload.actionId = "run-connectivity-diagnostics";
      statusPayload.actionLabel = "Run diagnostics";
    }
    onStatus?.(statusPayload);
  }

  async function processStreamingSentenceQueue() {
    if (streamQueueProcessingRef.current || !voiceProfile.enabled || !personality) {
      return;
    }

    const generation = speechSessionRef.current.generation;
    const selectedEngine = String(voiceProfile.engine || "auto").trim().toLowerCase();
    // A previous ElevenLabs quota miss pins the rest of the page session to
    // Cartesia. An explicit Piper (or any other saved engine) cancels that pin.
    if (selectedEngine && selectedEngine !== "auto" && selectedEngine !== "elevenlabs") {
      streamEngineOverrideRef.current = null;
    }
    streamQueueProcessingRef.current = true;
    setIsGeneratingAudio(true);
    let pausedForPlayback = false;
    let activeController = null;

    const turnStillOwnsQueue = () => speechSessionRef.current.generation === generation;

    try {
      while (turnStillOwnsQueue()) {
        const session = speechSessionRef.current;
        if (session.readyIds.length >= MAX_STREAM_READY_AUDIO && streamPlaybackActiveRef.current) {
          pausedForPlayback = true;
          break;
        }

        const nextSentence = takeNextPending(session, generation);
        if (!nextSentence) {
          break;
        }

        activeController = new AbortController();
        ttsRequestAbortRef.current = activeController;
        const queuedOverride = streamEngineOverrideRef.current
          ? { engine: streamEngineOverrideRef.current }
          : null;
        const requestMeta = {
          segmentIndex: nextSentence.segmentIndex,
          queueDepthAtRequest: getStreamQueueDepth(),
          streamingSegment: true,
          responseKey: streamAutoplaySessionRef.current || `${personality.id}:live`,
        };

        let audioResult;
        try {
          audioResult = await requestSpeechAudio(nextSentence.text, activeController, {
            ...requestMeta,
            voiceProfileOverride: queuedOverride,
          });
        } catch (error) {
          if (!turnStillOwnsQueue() || error?.name === "AbortError") {
            break;
          }
          const activeEngine = String(queuedOverride?.engine || voiceProfile?.engine || "").toLowerCase();
          if (activeEngine === "cartesia" || !isElevenLabsCreditError(error)) {
            noteStreamSynthesisFailure(generation, nextSentence.id, error);
            continue;
          }
          streamEngineOverrideRef.current = "cartesia";
          onStatus?.({
            type: "info",
            message: "ElevenLabs quota is used up. Continuing the rest of this reply on Cartesia.",
          });
          try {
            activeController = new AbortController();
            ttsRequestAbortRef.current = activeController;
            audioResult = await requestSpeechAudio(nextSentence.text, activeController, {
              ...requestMeta,
              voiceProfileOverride: { engine: "cartesia" },
            });
          } catch (retryError) {
            if (!turnStillOwnsQueue() || retryError?.name === "AbortError") {
              break;
            }
            noteStreamSynthesisFailure(generation, nextSentence.id, retryError);
            continue;
          }
        }

        const outcome = settleSynthesis(speechSessionRef.current, generation, nextSentence.id, true);
        if (outcome !== "generated") {
          if (audioResult?.url) {
            URL.revokeObjectURL(audioResult.url);
          }
          if (!turnStillOwnsQueue()) {
            break;
          }
          continue;
        }

        speechAudioByIdRef.current.set(nextSentence.id, audioResult);
        if (audioResult?.sentenceStream && Array.isArray(audioResult.clips) && audioResult.clips.length > 1) {
          sentencePlaylistRef.current = {
            generation,
            clips: audioResult.clips,
            cursor: 0,
            done: true,
            waiting: false,
          };
        }
        // isAudioPlaying belongs to the render that started this processor.
        // The opening lines of a reply are short, so they can finish before
        // the next Cartesia clip returns and leave that flag true while
        // nothing is actually playing. The ref tracks the clip itself.
        if (!streamPlaybackActiveRef.current && turnStillOwnsQueue()) {
          playNextQueuedStreamAudio({ silentAutoplayBlock: true });
        }
      }
    } catch (error) {
      if (turnStillOwnsQueue()) {
        reportStreamSpeechError(error);
      }
    } finally {
      if (ttsRequestAbortRef.current === activeController) {
        ttsRequestAbortRef.current = null;
      }
      streamQueueProcessingRef.current = false;
      const session = speechSessionRef.current;
      if (session.generation !== generation) {
        if (session.pendingIds.length > 0) {
          void processStreamingSentenceQueue();
        } else {
          setIsGeneratingAudio(false);
        }
        return;
      }
      setIsGeneratingAudio(false);
      if (!streamPlaybackActiveRef.current && session.readyIds.length > 0) {
        playNextQueuedStreamAudio({ silentAutoplayBlock: true });
      }
      if (!pausedForPlayback && session.pendingIds.length > 0) {
        void processStreamingSentenceQueue();
      }
    }
  }

  function handlePlaybackRateChange(rate) {
    speechPlaybackRateRef.current = rate;
    setSpeechPlaybackRate(rate);
    const audioElement = audioRef.current;
    if (audioElement instanceof HTMLAudioElement) {
      audioElement.playbackRate = rate;
    }
  }

  function stopSpeaking() {
    const hadPendingRequest = Boolean(ttsRequestAbortRef.current);
    const audioElement = audioRef.current;
    const hadActivePlayback = Boolean(
      audioElement instanceof HTMLAudioElement &&
      !audioElement.paused &&
      !audioElement.ended,
    );

    if (audioElement instanceof HTMLAudioElement) {
      audioElement.pause();
    }

    streamStoppedSessionRef.current = streamAutoplaySessionRef.current
      || (isSending && personality?.id != null ? `${personality.id}:${messages.length}` : null);
    streamAutoplaySessionRef.current = null;
    clearStreamingAutoplayQueues({ revokeQueuedAudio: true });

    if (audioElement instanceof HTMLAudioElement) {
      try {
        audioElement.currentTime = 0;
      } catch {
        // The clip URL may already have been revoked with the queue.
      }
    }

    setIsGeneratingAudio(false);
    setIsAudioPlaying(false);
    setCurrentAudioIsCached(false);
    clearActiveSfxPlayback();
    pendingAfterSfxTagsRef.current = [];
    pendingSfxTimelineRef.current = [];
    sfxPlayQueueRef.current = [];
    lastSfxPlaybackKeyRef.current = "";
    sfxScheduleRef.current = [];
    sfxAfterRef.current = [];
    sfxArmedRef.current = false;
    if (sfxCheckerRef.current && audioRef.current) {
      audioRef.current.removeEventListener('timeupdate', sfxCheckerRef.current);
      sfxCheckerRef.current = null;
    }

    if (hadPendingRequest || hadActivePlayback || isGeneratingAudio || isAudioPlaying) {
      onStatus?.({
        type: "info",
        message: "Voice stopped. Any pending TTS generation was canceled.",
      });
    }
  }

  function clearSentencePlaylist() {
    if (sentencePauseTimerRef.current) {
      window.clearTimeout(sentencePauseTimerRef.current);
      sentencePauseTimerRef.current = null;
    }
    const playlist = sentencePlaylistRef.current;
    sentencePlaylistRef.current = null;
    if (!playlist) return;
    for (const clip of playlist.clips || []) {
      if (clip?.url && clip.url !== audioUrlRef.current) {
        URL.revokeObjectURL(clip.url);
      }
    }
  }

  function beginClipPlayback(clip, generation, { silentAutoplayBlock = false } = {}) {
    if (!clip?.url || speechSessionRef.current.generation !== generation) {
      return false;
    }

    setCurrentAudioIsCached(!!clip.fromCache);
    setVoiceTelemetry(clip.telemetry || null);

    if (clip.telemetry?.fallbackUsed) {
      const fallbackFrom = String(clip.telemetry.fallbackFrom || "primary engine");
      const chosenEngine = String(clip.telemetry.chosenEngine || clip.engine || "fallback engine");
      onStatus?.({
        type: "success",
        message: `TTS fallback active: ${fallbackFrom} failed, switched to ${chosenEngine}.`,
      });
    }

    clearActiveSfxPlayback();
    pendingAfterSfxTagsRef.current = [];
    pendingSfxTimelineRef.current = [];
    sfxPlayQueueRef.current = [];
    lastSfxPlaybackKeyRef.current = "";
    sfxScheduleRef.current = [];
    sfxAfterRef.current = [];
    sfxArmedRef.current = false;
    if (sfxCheckerRef.current && audioRef.current) {
      audioRef.current.removeEventListener("timeupdate", sfxCheckerRef.current);
      sfxCheckerRef.current = null;
    }

    const timeline = Array.isArray(clip.sfxTimeline) ? clip.sfxTimeline : [];
    pendingSfxTimelineRef.current = timeline;
    const playQueue = buildSfxPlayQueue(
      clip.text || latestAssistantSpeechText || "",
      timeline,
      personality,
    );
    sfxPlayQueueRef.current = playQueue;
    if (new URLSearchParams(window.location.search).has("debug=sfx") && playQueue.length > 0) {
      console.log("SFX PLAY QUEUE", playQueue);
    }
    setLastMessageSfx(timeline);
    armClipPlayback(clip.url, generation, { silentAutoplayBlock });
    return true;
  }

  function scheduleSentenceClip(playlist, index, delayMs, generation) {
    if (sentencePauseTimerRef.current) {
      window.clearTimeout(sentencePauseTimerRef.current);
    }
    sentencePauseTimerRef.current = window.setTimeout(() => {
      sentencePauseTimerRef.current = null;
      if (sentencePlaylistRef.current !== playlist) return;
      if (speechSessionRef.current.generation !== generation) return;
      beginClipPlayback(playlist.clips[index], generation, { silentAutoplayBlock: true });
    }, Math.max(0, Number(delayMs) || 0));
  }

  function resumePlaylistIfWaiting(generation) {
    const playlist = sentencePlaylistRef.current;
    if (!playlist || playlist.generation !== generation || !playlist.waiting) return;
    const nextIndex = playlist.cursor + 1;
    if (nextIndex >= playlist.clips.length) {
      if (playlist.done) {
        sentencePlaylistRef.current = null;
        setIsAudioPlaying(false);
      }
      return;
    }
    const elapsed = Date.now() - Number(playlist.endedAt || 0);
    const delay = Math.max(0, Number(playlist.waitPauseMs || 0) - elapsed);
    playlist.waiting = false;
    playlist.cursor = nextIndex;
    scheduleSentenceClip(playlist, nextIndex, delay, generation);
  }

  function continueSentencePlaylist() {
    const playlist = sentencePlaylistRef.current;
    const generation = speechSessionRef.current.generation;
    if (!playlist || playlist.generation !== generation) return false;
    const pauseMs = Number(playlist.clips[playlist.cursor]?.pauseMs || 0);
    const nextIndex = playlist.cursor + 1;
    if (nextIndex < playlist.clips.length) {
      playlist.cursor = nextIndex;
      scheduleSentenceClip(playlist, nextIndex, pauseMs, generation);
      return true;
    }
    if (!playlist.done) {
      playlist.waiting = true;
      playlist.waitPauseMs = pauseMs;
      playlist.endedAt = Date.now();
      return true;
    }
    sentencePlaylistRef.current = null;
    return false;
  }

  async function generateAudio(text, { silentAutoplayBlock = false } = {}) {
    if (!voiceProfile.enabled || !text.trim() || !personality) {
      return;
    }

    // Manual/single-shot playback takes ownership from streaming queue mode.
    const activeAudio = audioRef.current;
    if (activeAudio instanceof HTMLAudioElement && !activeAudio.paused) {
      activeAudio.pause();
    }
    streamAutoplaySessionRef.current = null;
    clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
    const generationAtStart = speechSessionRef.current.generation;
    const replayChunks = String(voiceProfile.engine || "").toLowerCase() === "fish"
      ? collectFishSpeechPieces(text)
      : collectTwoSentenceSpeech(text);

    if (new URLSearchParams(window.location.search).get("debug") === "audio") {
      console.info("[VOXIS AUDIO] batch chunk plan", {
        engine: voiceProfile.engine,
        inputChars: String(text || "").length,
        inputPrefix: String(text || "").slice(0, 240),
        chunks: replayChunks.map((chunk, index) => ({ index, chars: chunk.length, prefix: chunk.slice(0, 240) })),
      });
    }
    if (replayChunks.length > 1) {
      const replaySession = `${personality.id}:replay:${Date.now()}`;
      streamAutoplaySessionRef.current = replaySession;
      streamAutoplayUsedRef.current = true;
      for (let index = 0; index < replayChunks.length; index += 1) {
        const chunkText = normalizeSpeechChunk(replayChunks[index]);
        if (!chunkText) continue;
        submitSentence(speechSessionRef.current, generationAtStart, {
          text: chunkText,
          key: `${replaySession}:${index}:${chunkText}`,
          segmentIndex: index,
        });
      }
      void processStreamingSentenceQueue();
      return;
    }

    // Replay reuses a saved clip for the same text, engine, and voice.
    // A clip spoken by a different engine does not count, so Cartesia is
    // generated once and then replayed without another provider call.
    setIsGeneratingAudio(true);
    const controller = new AbortController();
    ttsRequestAbortRef.current = controller;

    let playedStream = false;
    try {
      const audioResult = await requestSpeechAudio(text, controller, {
        responseKey: `${personality.id}:reply:${text}`,
        onSentence: (clip, clips) => {
          if (speechSessionRef.current.generation !== generationAtStart) {
            if (clip?.url) URL.revokeObjectURL(clip.url);
            return;
          }
          if (!sentencePlaylistRef.current || sentencePlaylistRef.current.generation !== generationAtStart) {
            sentencePlaylistRef.current = {
              generation: generationAtStart,
              clips,
              cursor: 0,
              done: false,
              waiting: false,
            };
          } else {
            sentencePlaylistRef.current.clips = clips;
          }
          if (!playedStream) {
            playedStream = true;
            beginClipPlayback(clip, generationAtStart, { silentAutoplayBlock });
            return;
          }
          resumePlaylistIfWaiting(generationAtStart);
        },
      });
      if (speechSessionRef.current.generation !== generationAtStart) {
        if (audioResult?.url && audioResult.url !== audioUrlRef.current) {
          URL.revokeObjectURL(audioResult.url);
        }
        return;
      }
      if (audioResult?.sentenceStream) {
        if (sentencePlaylistRef.current?.generation === generationAtStart) {
          sentencePlaylistRef.current.done = true;
          sentencePlaylistRef.current.clips = audioResult.clips;
          resumePlaylistIfWaiting(generationAtStart);
        }
        return;
      }

      beginClipPlayback({
        url: audioResult.url,
        fromCache: audioResult.fromCache,
        telemetry: audioResult.telemetry,
        sfxTimeline: audioResult.sfxTimeline,
        text: latestAssistantSpeechText || text,
      }, generationAtStart, { silentAutoplayBlock });
    } catch (error) {
      if (error?.name === "AbortError") {
        return;
      }
      if (
        sentencePlaylistRef.current?.generation === generationAtStart
        && sentencePlaylistRef.current.clips.length > 0
      ) {
        sentencePlaylistRef.current.done = true;
        resumePlaylistIfWaiting(generationAtStart);
      }

      const statusPayload = {
        type: "error",
        message: buildTtsErrorMessage(error),
      };
      if (Boolean(error?.isHtmlErrorPage) && Number(error?.httpStatus || 0) === 502) {
        statusPayload.actionId = "run-connectivity-diagnostics";
        statusPayload.actionLabel = "Run diagnostics";
      }
      onStatus?.(statusPayload);
    } finally {
      if (ttsRequestAbortRef.current === controller) {
        ttsRequestAbortRef.current = null;
      }
      setIsGeneratingAudio(false);
    }
  }

  function handleAudioEnded() {
    const endedElement = audioRef.current;
    if (endedElement instanceof HTMLAudioElement && endedElement.__voxisPriming) {
      return;
    }
    // A cold start used to fire ended while the playhead was still on the
    // opening words. That advanced the queue and the first sentence never spoke.
    if (endedElement instanceof HTMLAudioElement) {
      const endedDuration = Number(endedElement.duration);
      const endedPosition = Number(endedElement.currentTime);
      if (
        Number.isFinite(endedDuration)
        && endedDuration > 0.5
        && Number.isFinite(endedPosition)
        && endedPosition < 0.25
      ) {
        return;
      }
    }
    const endedUrl = String(audioUrlRef.current || "");
    // ended, error, and a rejected play() can all arrive for one clip.
    if (endedUrl && clipAdvanceUrlRef.current === endedUrl) {
      return;
    }

    const ticket = playbackTicketRef.current;
    playbackTicketRef.current = null;
    const generationNow = speechSessionRef.current.generation;
    const staleTicket = Boolean(ticket) && ticket.generation !== generationNow;
    if (ticket && !staleTicket) {
      settlePlaybackCompleted(speechSessionRef.current, ticket.generation, ticket.id);
    }

    if (!phonePlaybackAdapterRef.current?.isPlaying()) {
      setIsAudioPlaying(false);
    }
    if (staleTicket) {
      streamPlaybackActiveRef.current = false;
      return;
    }
    if (endedUrl) {
      clipAdvanceUrlRef.current = endedUrl;
    }

    // play after SFX using the precomputed after list
    const afters = sfxAfterRef.current;
    const el = audioRef.current;
    afters.forEach((item) => {
      if (!item.played) {
        item.played = true;
        playSfxTag(item.tag, el, item.event);
      }
    });
    sfxAfterRef.current = [];

    // cleanup timeupdate checker
    if (sfxCheckerRef.current && el) {
      el.removeEventListener('timeupdate', sfxCheckerRef.current);
      sfxCheckerRef.current = null;
    }
    clearSfxClock();
    sfxArmedRef.current = false;
    sfxScheduleRef.current = [];

    const afterTags = [...pendingAfterSfxTagsRef.current];
    pendingAfterSfxTagsRef.current = [];
    for (const tag of afterTags) {
      // After end of speech: no need to pause main (it's already ended)
      playSfxTag(tag);
    }
    clearActiveSfxPlayback();

    if (continueSentencePlaylist()) {
      return;
    }

    const session = speechSessionRef.current;
    if (session.generation !== generationNow) {
      streamPlaybackActiveRef.current = false;
      return;
    }

    if (session.readyIds.length > 0) {
      playNextQueuedStreamAudio({ silentAutoplayBlock: true });
      if (session.pendingIds.length > 0 && !streamQueueProcessingRef.current) {
        void processStreamingSentenceQueue();
      }
      return;
    }

    streamPlaybackActiveRef.current = false;
    if (session.pendingIds.length > 0 && !streamQueueProcessingRef.current) {
      void processStreamingSentenceQueue();
    }
  }

  async function handleSaveVoiceProfile() {
    setIsSavingVoice(true);

    try {
      await onSaveVoiceProfile({
        enabled: voiceProfile.enabled,
        autoplay: voiceProfile.autoplay,
        engine: voiceProfile.engine,
        pitch: Number(voiceProfile.pitch),
        rate: Number(voiceProfile.rate),
        preferredVoice: voiceProfile.preferredVoice,
        providerVoice: voiceProfile.providerVoice || voiceProfile.preferredVoice,
        kokoroVoice: voiceProfile.kokoroVoice || "af_heart",
        elevenLabsVoiceId: voiceProfile.elevenLabsVoiceId || "",
        elevenLabsModel: voiceProfile.elevenLabsModel || "eleven_multilingual_v2",
        providerModel: voiceProfile.providerModel,
        cartesiaVoiceId: voiceProfile.cartesiaVoiceId || "",
        cartesiaModel: voiceProfile.cartesiaModel || "sonic-3",
        fishReferenceId: String(voiceProfile.fishReferenceId || "").trim(),
        fishModel: String(voiceProfile.fishModel || "").trim(),
        sfxVolume: Number(voiceProfile.sfxVolume ?? 1.0),
        piperModelPath: voiceProfile.piperModelPath,
        piperSpeaker: voiceProfile.piperSpeaker,
      });
    } finally {
      setIsSavingVoice(false);
    }
  }

  async function handleNeuralMemoryUpdate({ memoryId, content, memoryType }) {
    if (!memoryId) {
      onStatus?.({ type: "error", message: "Memory id is missing for inline edit." });
      return;
    }

    if (onUpdateMemory) {
      const ok = await onUpdateMemory({ memoryId, content, memoryType });
      if (!ok) {
        onStatus?.({ type: "error", message: "Failed to update memory." });
        return;
      }
      onStatus?.({ type: "success", message: "Memory updated." });
      return;
    }

    const response = await authFetch(`/memory/${memoryId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content,
        memoryType,
      }),
    });

    if (!response.ok) {
      onStatus?.({ type: "error", message: "Failed to update memory." });
      return;
    }

    onStatus?.({ type: "success", message: "Memory updated." });
  }

  function handleOpenEditorTarget(target) {
    onOpenPersonaEditor?.(target);
  }

  async function handleSubmit(event) {
    event.preventDefault();

    const message = draft.trim() || (attachedFile ? "Please review the attached file." : "");
    if (!message || isSending) {
      return;
    }

    // Voice input is still listening when Enter sends. Its final result
    // writes the whole transcript back into the box unless this session is ignored.
    recognitionEpochRef.current += 1;
    draftRef.current = "";
    setDraft("");
    setAttachedFile(null);
    if (recognitionRef.current) {
      stopRecognitionSession(false);
    }
    const currentVisionFrames = selectFreshVisionFrames(visionFrames)
      .map((frame) => ({
        dataUrl: frame.dataUrl,
        localIdentity: frame.localIdentity || null,
      }));
    let attachmentPayload = null;
    try {
      attachmentPayload = attachedFile ? await prepareChatAttachment(attachedFile) : null;
    } catch (error) {
      setAttachedFile(attachedFile);
      onStatus?.({ type: "error", message: error?.message || "Unable to read the selected file." });
      return;
    }
    const sendResult = await onSend(message, currentVisionFrames, attachmentPayload ? [attachmentPayload] : []);
    if (sendResult !== false && attachmentPayload) handleRemoveFile();
    else if (attachedFile) setAttachedFile(attachedFile);
    if (shouldClearVisionFramesAfterSend(sendResult)) {
      setVisionFrames([]);
    }
  }

  function handleKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSubmit(event);
    }
  }

  function handleFileSelect(event) {
    const file = event.target.files?.[0];
    if (file) {
      setAttachedFile(file);
    }
  }

  async function prepareChatAttachment(file) {
    const name = String(file?.name || "attachment").slice(0, 180);
    const extension = name.split(".").pop().toLowerCase();
    const declaredType = String(file?.type || "").toLowerCase();
    const imageType = ["image/jpeg", "image/png", "image/webp"].includes(declaredType)
      ? declaredType
      : ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" })[extension];
    if (imageType === "image/jpeg" && file.size <= 450 * 1024) {

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read the image attachment."));
        reader.readAsDataURL(file);
      });
      return { name, type: "image/jpeg", dataUrl };
    }
    if (imageType === "image/png" || imageType === "image/webp" || imageType === "image/jpeg") {
      if (file.size > 15 * 1024 * 1024) {
        throw new Error("Image attachments must be 15 MB or smaller before conversion.");
      }

      let image = null;
      let objectUrl = null;
      try {
        if (typeof createImageBitmap === "function") {
          image = await createImageBitmap(file);
        } else {
          objectUrl = URL.createObjectURL(file);
          image = await new Promise((resolve, reject) => {
            const element = new Image();
            element.onload = () => resolve(element);
            element.onerror = () => reject(new Error("Could not decode the image attachment."));
            element.src = objectUrl;
          });
        }

        const sourceWidth = Number(image.width || image.naturalWidth);
        const sourceHeight = Number(image.height || image.naturalHeight);
        if (!sourceWidth || !sourceHeight || sourceWidth > 12000 || sourceHeight > 12000 || sourceWidth * sourceHeight > 50000000) {
          throw new Error("The image dimensions are too large to attach safely.");
        }

        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Image conversion is unavailable in this browser.");

        let scale = Math.min(1, 2048 / Math.max(sourceWidth, sourceHeight));
        let quality = 0.88;
        for (let attempt = 0; attempt < 14; attempt += 1) {
          canvas.width = Math.max(1, Math.round(sourceWidth * scale));
          canvas.height = Math.max(1, Math.round(sourceHeight * scale));
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);

          const jpegBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
          if (!jpegBlob) throw new Error("Could not convert the image to JPEG.");
          if (jpegBlob.size <= 450 * 1024) {
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ""));
              reader.onerror = () => reject(new Error("Could not read the converted image."));
              reader.readAsDataURL(jpegBlob);
            });
            return { name, type: "image/jpeg", dataUrl };
          }

          if (quality > 0.68) {
            quality = Math.max(0.68, quality - 0.08);
          } else {
            scale *= 0.82;
            quality = 0.84;
          }
        }
        throw new Error("This image could not be reduced below the 450 KB attachment limit.");
      } finally {
        image?.close?.();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
    }

    const supportedText = new Set(["txt", "md", "csv", "json", "xml", "html", "htm", "log"]);
    if (supportedText.has(extension) || String(file.type || "").toLowerCase().startsWith("text/") || file.type === "application/json") {
      if (file.size > 120 * 1024) throw new Error("Text attachments must be 120 KB or smaller.");
      return { name, type: "text/plain", text: await file.text() };
    }
    throw new Error("Unsupported file type. Use JPG, PNG, WebP, TXT, MD, CSV, JSON, XML, HTML, or LOG.");
  }

  function handleFileButtonClick() {
    fileInputRef.current?.click();
  }

  function handleRemoveFile() {
    setAttachedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleDragOver(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }

  function handleDragLeave(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);

    const file = event.dataTransfer.files?.[0];
    if (file) {
      setAttachedFile(file);
    }
  }

  const stopMicEnergyTracking = useCallback(() => {
    if (micEnergyTimerRef.current) {
      window.clearInterval(micEnergyTimerRef.current);
      micEnergyTimerRef.current = null;
    }

    if (micStreamRef.current) {
      try {
        for (const track of micStreamRef.current.getTracks()) {
          track.stop();
        }
      } catch {
        /* ignore */
      }
      micStreamRef.current = null;
    }

    if (micAudioContextRef.current) {
      void micAudioContextRef.current.close().catch(() => {
        /* ignore */
      });
      micAudioContextRef.current = null;
    }

    micAnalyserRef.current = null;
    micDataArrayRef.current = null;
    smoothedMicEnergyRef.current = 0;
  }, []);

  const startMicEnergyTracking = useCallback(async () => {
    // Live call stability takes priority over mic-reactive cosmetics.
    // The separate capture path was contributing to browser instability in the field,
    // so we intentionally keep the reactor driven by playback/state instead.
    if (micEnergyTimerRef.current || isAudioPlaying || !recordingRequestedRef.current) {
      return;
    }
    return;
  }, [isAudioPlaying]);

  const clearRecognitionTimers = useCallback(() => {
    if (recognitionRestartTimerRef.current) {
      window.clearTimeout(recognitionRestartTimerRef.current);
      recognitionRestartTimerRef.current = null;
    }
    if (recognitionInactivityTimerRef.current) {
      window.clearTimeout(recognitionInactivityTimerRef.current);
      recognitionInactivityTimerRef.current = null;
    }
  }, []);

  const stopRecognitionSession = useCallback((clearRequested = false) => {
    if (clearRequested) {
      recordingRequestedRef.current = false;
    }
    clearRecognitionTimers();

    const activeRecognition = recognitionRef.current;
    recognitionRef.current = null;
    if (activeRecognition) {
      try {
        activeRecognition.stop();
      } catch {
        /* ignore */
      }
    }

    stopMicEnergyTracking();

    if (clearRequested) {
      setIsRecording(false);
    }
  }, [clearRecognitionTimers, stopMicEnergyTracking]);

  const handleRecognitionSilenceTimeout = useCallback(() => {
    if (!recordingRequestedRef.current) {
      return false;
    }

    stopRecognitionSession(true);
    return false;
  }, [stopRecognitionSession]);

  const resetRecognitionInactivityTimer = useCallback(() => {
    if (recognitionInactivityTimerRef.current) {
      window.clearTimeout(recognitionInactivityTimerRef.current);
      recognitionInactivityTimerRef.current = null;
    }

    recognitionInactivityTimerRef.current = window.setTimeout(() => {
      const shouldContinueMonitoring = handleRecognitionSilenceTimeout();
      if (shouldContinueMonitoring) {
        resetRecognitionInactivityTimer();
      }
    }, VOICE_CAPTURE_SILENCE_TIMEOUT_MS);
  }, [handleRecognitionSilenceTimeout]);

  const startRecognitionSession = useCallback(() => {
    if (!recordingRequestedRef.current || recognitionRef.current || isAudioPlaying || isGeneratingAudio || isSending) {
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      recordingRequestedRef.current = false;
      setIsRecording(false);
      onStatus?.({ type: "error", message: "Speech recognition is not supported in this browser." });
      return;
    }

    clearRecognitionTimers();
    const recognition = new SpeechRecognition();
    const recognitionEpoch = recognitionEpochRef.current;
    const draftPrefix = String(draftRef.current || "").trim();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onstart = () => {
      resetRecognitionInactivityTimer();
      startMicEnergyTracking();
    };

    recognition.onresult = (event) => {
      if (recognitionEpoch !== recognitionEpochRef.current) {
        return;
      }

      const transcript = Array.from(event.results)
        .map((result) => String(result?.[0]?.transcript || "").trim())
        .filter(Boolean)
        .join(" ")
        .trim();

      if (!transcript) {
        return;
      }

      const nextDraft = [draftPrefix, transcript].filter(Boolean).join(" ").trim();
      setDraft(nextDraft);
      resetRecognitionInactivityTimer();
    };

    recognition.onerror = (event) => {
      recognitionRef.current = null;
      clearRecognitionTimers();

      const code = String(event?.error || "").toLowerCase();
      if (["not-allowed", "service-not-allowed"].includes(code)) {
        recordingRequestedRef.current = false;
        setIsRecording(false);
        onStatus?.({
          type: "error",
          message: "Microphone access is blocked. Allow mic permission in your browser and try again.",
        });
        return;
      }

      if (code === "audio-capture") {
        recordingRequestedRef.current = false;
        setIsRecording(false);
        onStatus?.({
          type: "error",
          message: "No usable microphone was found. Check your input device and try again.",
        });
        return;
      }

      if (code && !["aborted", "no-speech"].includes(code)) {
        console.error("Speech recognition error:", code);
      }
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      clearRecognitionTimers();

      if (!recordingRequestedRef.current) {
        setIsRecording(false);
        return;
      }

      if (isAudioPlaying || isGeneratingAudio || isSending) {
        return;
      }

      recognitionRestartTimerRef.current = window.setTimeout(() => {
        startRecognitionSession();
      }, VOICE_CAPTURE_RESTART_DELAY_MS);
    };

    recognitionRef.current = recognition;

    try {
      recognition.start();
      setIsRecording(true);
    } catch {
      recognitionRef.current = null;
      recordingRequestedRef.current = false;
      setIsRecording(false);
      onStatus?.({ type: "error", message: "Unable to start microphone capture in this browser." });
    }
  }, [clearRecognitionTimers, isAudioPlaying, isGeneratingAudio, isSending, onStatus, resetRecognitionInactivityTimer, startMicEnergyTracking]);

  useEffect(() => {
    if (isAudioPlaying || isGeneratingAudio || isSending) {
      if (recognitionRef.current) {
        stopRecognitionSession(false);
      }
      return;
    }

    if (recordingRequestedRef.current && !recognitionRef.current) {
      startRecognitionSession();
    }
  }, [isAudioPlaying, isGeneratingAudio, isSending, startRecognitionSession, stopRecognitionSession]);

  useEffect(() => {
    return () => {
      recordingRequestedRef.current = false;
      phoneActiveRef.current = false;
      phonePlaybackAdapterRef.current?.dispose();
      phonePlaybackAdapterRef.current = null;
      if (phoneCaptureRef.current) {
        phoneCaptureRef.current.dispose();
        phoneCaptureRef.current = null;
      }
      phoneSessionRef.current?.stop();
      phoneSessionRef.current = null;
      stopRecognitionSession(true);
      stopMicEnergyTracking();

      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }

      if (zoneShiftTimerRef.current) {
        window.clearTimeout(zoneShiftTimerRef.current);
      }

      if (personalityEventsTimerRef.current) {
        window.clearTimeout(personalityEventsTimerRef.current);
      }

      if (audioRef.current instanceof HTMLAudioElement) {
        audioRef.current.pause();
      }
      clearStreamingAutoplayQueues({ revokeQueuedAudio: true });
    };
  }, []);

  function toggleRecording() {
    if (!("webkitSpeechRecognition" in window) && !("SpeechRecognition" in window)) {
      onStatus?.({ type: "error", message: "Speech recognition is not supported in this browser." });
      return;
    }

    if (isLiveCallActive || phoneActiveRef.current) {
      stopPhoneSession();
      return;
    }

    if (recordingRequestedRef.current) {
      stopRecognitionSession(true);
    } else {
      recordingRequestedRef.current = true;
      startRecognitionSession();
    }
  }

  function stopPhoneSession() {
    phoneActiveRef.current = false;
    phoneBrainRef.current?.abort?.("cancelled");
    phoneBrainRef.current = null;
    const phonePlayback = phonePlaybackAdapterRef.current;
    phonePlaybackAdapterRef.current = null;
    phonePlayback?.stop();
    phonePlayback?.dispose();
    phoneReplyTextRef.current = "";
    phoneHearingRef.current?.reset();
    phoneHearingRef.current = null;
    const session = phoneSessionRef.current;
    phoneSessionRef.current = null;
    session?.stop();
    phoneCaptureRef.current?.stop();
    phoneCaptureRef.current = null;
    const audioElement = audioRef.current;
    if (audioElement instanceof HTMLAudioElement) {
      audioElement.pause();
    }
    setIsAudioPlaying(false);
    setIsLiveCallActive(false);
    setPhonePhase("idle");
    setLiveCallDraft("");
    liveCallMutedRef.current = false;
    setLiveCallMuted(false);
  }

  useEffect(() => {
    const nextId = personality?.id ?? null;
    const previousId = phonePersonalityIdRef.current;
    phonePersonalityIdRef.current = nextId;
    if (previousId == null || nextId === previousId || !phoneActiveRef.current) {
      return;
    }
    stopPhoneSession();
  }, [personality?.id]);

  function releasePhoneMic() {
    phoneCaptureRef.current?.release();
  }

  function pausePhoneCapture() {
    setLiveCallDraft("");
    phoneCaptureRef.current?.hold();
  }

  function startPhoneRecognition() {
    phoneCaptureRef.current?.start();
  }

  function playPhoneAudio(url, text) {
    phonePlaybackAdapterRef.current?.start(url, phonePlaybackTurnIdRef.current, text);
  }

  function startPhoneSession() {
    const sidecarCapture = liveCallUsesSidecar();
    const sessionPersonalityId = personalityIdRef.current;
    // One identifier for the whole call, shared by the coordinator and the
    // capture adapter so every event is attributable to this session.
    const liveCallSessionId = `lc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    liveCallMutedRef.current = false;
    setLiveCallMuted(false);
    if (!sidecarCapture && !("webkitSpeechRecognition" in window) && !("SpeechRecognition" in window)) {
      onStatus?.({ type: "error", message: "Speech recognition is not supported in this browser." });
      return;
    }

    stopRecognitionSession(true);
    phoneActiveRef.current = true;
    setIsLiveCallActive(true);
    setLiveCallDraft("");
    phoneCaptureRef.current = sidecarCapture
      ? createSidecarCaptureAdapter({
        active: () => phoneActiveRef.current,
        sessionId: liveCallSessionId,
        onStatus,
        onError: () => {
          stopPhoneSession();
        },
        onMute: ({ muted }) => {
          if (!phoneActiveRef.current) {
            return;
          }
          liveCallMutedRef.current = Boolean(muted);
          setLiveCallMuted(Boolean(muted));
        },
        onSpeechStart: (event) => {
          if (!phoneActiveRef.current) {
            return;
          }
          // speech_start while speaking or thinking invalidates the assistant
          // turn. During the caller's own turn it only keeps the buffer open.
          phoneSessionRef.current?.noteSpeechStart(event);
        },
        onPartial: (event) => {
          if (!phoneActiveRef.current) {
            return;
          }
          // Preserve the event's originating session and mute epoch so the
          // coordinator can reject a stale partial instead of accepting it.
          phoneSessionRef.current?.notePartial(event?.text || "", {
            utteranceId: event?.utteranceId,
            sessionId: event?.sessionId,
            muteEpoch: event?.muteEpoch,
          });
        },
        onEndpoint: (event) => {
          if (!phoneActiveRef.current) {
            return;
          }
          // A sidecar endpoint is one speech segment. The session appends it
          // and commits only after the turn-finalization delay. Spread the
          // event so sessionId/muteEpoch survive the hand-off.
          phoneSessionRef.current?.noteSegment({
            ...event,
            text: event?.text || "",
            final: true,
          });
        },
      })
      : createLiveCallCaptureAdapter({
        onTranscript: (results) => phoneHearingRef.current?.pushResults(results),
        onError: () => {
          stopPhoneSession();
        },
        onStatus,
        active: () => phoneActiveRef.current,
        playing: () => phonePlaybackAdapterRef.current?.isPlaying() ?? false,
        hearing: () => phoneHearingRef.current,
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: (id) => window.clearTimeout(id),
      });
    phonePlaybackAdapterRef.current = createLiveCallPlaybackAdapter({
      getPlaybackRate: () => speechPlaybackRateRef.current,
      requirePlaybackEvidence: true,
      onAudibleStart: () => setIsAudioPlaying(true),
      onSegmentDelivered: (segment) => {
        phoneSessionRef.current?.noteSegmentDelivered(segment);
        phoneBrainRef.current?.acknowledgeSegment(segment);
      },
      onSfxEvent: (event, _segment, audioElement) => {
        const allowedTags = getPersonaSfxTags(personality);
        if (isPersonaSfxAllowed(event?.tag, allowedTags)) {
          playSfxTag(event.tag, audioElement, event);
        }
      },
      onPlaybackEnded: () => {
        setIsAudioPlaying(false);
        phoneSessionRef.current?.notifyPlaybackEnded();
      },
      onPlaybackError: (playError) => {
        setIsAudioPlaying(false);
        // A failed second sentence used to leave the phase on speaking, so
        // the next thing the caller said was swallowed and the call hung.
        phoneBrainRef.current?.abort?.("cancelled");
        phoneSessionRef.current?.notifyPlaybackFailed();
        phoneSessionRef.current?.releaseInput();
        releasePhoneMic();
        onStatus?.({
          type: "info",
          message: `The live-call reply could not be played. ${playError?.message ? `(${playError.message})` : ""}`.trim(),
        });
      },
    });
    // The click that starts the call creates the owned element and plays a
    // silent clip on it. Later Piper sentences reuse that same element.
    phonePlaybackAdapterRef.current.unlock();
    phoneHearingRef.current?.reset();
    phoneHearingRef.current = sidecarCapture ? null : createLiveCallHearing({
      onTranscript: ({ text, final, endpointed }) => {
        if (phoneCaptureRef.current?.isHeld() || phoneCaptureRef.current?.isPaused() || !phoneActiveRef.current) {
          return;
        }
        phoneSessionRef.current?.noteTranscript({ text, final, endpointed });
      },
    });
    const brain = createPhoneBrainAdapter({
      authFetch,
      getPersonalityId: () => personalityIdRef.current,
      getVisionFrames: () => selectFreshVisionFrames(visionFramesRef.current)
        .map((frame) => frame.dataUrl),
      onUserTurn: ({ personalityId, userText }) => {
        setLiveCallDraft("");
        onRecordLiveExchange?.({ personalityId, userText });
      },
      onAudioSegment: (segment) => phonePlaybackAdapterRef.current?.enqueueSegment(segment) ?? false,
      onStreamComplete: (id) => {
        phoneSessionRef.current?.noteGenerationComplete(id);
        phonePlaybackAdapterRef.current?.completeTurn(id);
      },
      onStreamStop: () => phonePlaybackAdapterRef.current?.interrupt(),
      waitForPlaybackRoom: (limit) => phonePlaybackAdapterRef.current?.waitForCapacity(limit),
      deliveryTracking: true,
      onDeliveryError: (error) => onStatus?.({ type: "error", message: error.message }),
      onSegmentAcknowledged: (segment) => phoneSessionRef.current?.noteSegmentAcknowledged(segment),
    });
    phoneBrainRef.current = brain;
    phoneSessionRef.current = createLiveKitVoiceSession({
      turn: (args) => brain(args),
      sessionId: liveCallSessionId,
      onStatus,
      initialMessages: messages,
      trackDelivery: true,
      onDeliveredReply: ({ text, complete }) => onRecordLiveExchange?.({
        personalityId: sessionPersonalityId,
        assistantText: text,
        deliveryStatus: complete ? "complete" : "partial",
      }),
      onPhase: (phase) => {
        if (phoneActiveRef.current) {
          setPhonePhase(phase);
        }
        if (sidecarCapture) {
          // The worklet mic stays open so speech_start can barge in.
          if (phase === "listening") {
            phoneSessionRef.current?.releaseInput();
          }
          return;
        }
        if (phase === "speaking") {
          // The persona is audible. Stop the recognizer so its voice is not
          // written into the draft or the next turn.
          phoneSessionRef.current?.holdInput();
          pausePhoneCapture();
          return;
        }
        if (phase === "listening") {
          phoneSessionRef.current?.releaseInput();
          releasePhoneMic();
        }
      },
      onDraft: ({ text }) => {
        if (!phoneActiveRef.current || phoneCaptureRef.current?.isPaused()) {
          return;
        }
        setLiveCallDraft(String(text || ""));
      },
      onPlayback: ({ audioUrl, text, moodState, moodLabel, emotionFrame, turnId }) => {
        const reply = String(text || "").trim();
        phoneReplyTextRef.current = reply;
        phonePlaybackTurnIdRef.current = turnId ?? null;
        if (moodState && typeof moodState === "object") {
          setLiveSteppedMood(moodState);
        }
        onRecordLiveExchange?.({ personalityId: sessionPersonalityId, moodState, moodLabel });
        setLiveServerFrame(usableServerEmotionFrame(emotionFrame) ? emotionFrame : null);
        if (audioUrl) {
          playPhoneAudio(audioUrl, reply);
        }
      },
      onInterrupt: () => {
        phoneBrainRef.current?.abort?.("interrupted");
        phonePlaybackAdapterRef.current?.interrupt();
        phoneReplyTextRef.current = "";
        setIsAudioPlaying(false);
        phoneSessionRef.current?.releaseInput();
        releasePhoneMic();
      },
      onError: (error) => {
        onStatus?.({ type: "error", message: error?.message || "Voice turn failed." });
      },
    });
    phoneCaptureRef.current?.start();
    onStatus?.({
      type: "info",
      message: sidecarCapture
        ? "Live call started. Say hey voxis, then talk. Speech before the wake word is ignored, and the mic stays open while a reply plays."
        : "Live call started. Say hey voxis, then talk. Speech before the wake word is ignored, and the mic pauses while a reply plays.",
    });
  }

  function toggleLiveCall() {
    if (phoneActiveRef.current || isLiveCallActive) {
      stopPhoneSession();
      return;
    }
    startPhoneSession();
  }

  function toggleLiveCallMute() {
    if (!phoneActiveRef.current) {
      return;
    }
    const next = !liveCallMutedRef.current;
    // The coordinator owns the epoch. Both capture adapters update local state,
    // and the sidecar adapter sends the outbound control frame.
    const epoch = phoneSessionRef.current?.setMuted?.(next);
    phoneCaptureRef.current?.setMuted?.(next, epoch);
    // Holding input discards any captured-but-uncommitted speech and cancels
    // its endpoint timer, so a pre-mute utterance cannot commit after muting.
    // The browser-recognition adapter also aborts the live recognition session.
    if (next) {
      phoneSessionRef.current?.holdInput?.();
      setLiveCallDraft("");
    } else {
      phoneSessionRef.current?.releaseInput?.();
    }
    liveCallMutedRef.current = next;
    setLiveCallMuted(next);
  }

  if (!personality) {
    return (
      <>
        <style>{chatStyles}</style>
        <div className="chat-placeholder">
          Select a saved personality or create a new one before opening chat.
          <div>
            <button type="button" className="text-button" onClick={onJumpToBuilder}>
              Go to Character Request
            </button>
          </div>
        </div>
      </>
    );
  }

  const phaseSuggestsSpeech = ["generation", "reply", "token"].includes(String(livePhase || "").trim().toLowerCase());
  const avatarSpeaking = phaseSuggestsSpeech || isAudioPlaying;
  const isVoiceInputActive = isRecording && !isLiveCallActive;
  const liveCallStatusLabel = !isLiveCallActive
    ? ""
    : phonePhase === "speaking"
      ? "Speaking"
      : phonePhase === "thinking"
        ? "Thinking"
        : phonePhase === "listening"
          ? "Listening"
          : "Waiting";
  const liveCallStateClass = String(liveCallStatusLabel || "idle").toLowerCase().replace(/\s+/g, "-");
  const speechEnergy = isAudioPlaying ? 0.85 : 0;

  const contextMeter = activeUsage ? (
    <div
      className={`context-meter${usagePercent >= 90 ? " danger" : usagePercent >= 75 ? " warn" : ""}${contextMeterOpen ? " is-open" : ""}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setContextMeterOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && contextMeterOpen) {
          setContextMeterOpen(false);
          event.currentTarget.querySelector("button")?.focus();
        }
      }}
    >
      <button
        type="button"
        className="context-meter-summary"
        aria-expanded={contextMeterOpen}
        aria-controls={contextMeterDetailsId}
        title="Estimated context window usage for this chat turn."
        onClick={() => setContextMeterOpen((open) => !open)}
      >
        <span className="context-meter-label">Context Window</span>
        <span className="context-meter-value">{usagePercent}%</span>
      </button>
      <div id={contextMeterDetailsId} className="context-meter-details" aria-hidden={!contextMeterOpen}>
        <div className="context-meter-header">
          <span className="context-meter-details-title">Turn Usage Breakdown</span>
          <span className="context-meter-value">{usagePercent}%</span>
        </div>
        <div className="context-meter-track" aria-hidden="true">
          <div className="context-meter-fill" style={{ width: `${usagePercent}%` }} />
        </div>
        <div className="context-meter-meta">
          <span>{Number(activeUsage.totalTokens || 0).toLocaleString()} / {Number(activeUsage.maxTokens || 0).toLocaleString()} tokens</span>
          <span>{String(activeUsage.source || "estimate")}</span>
        </div>
        <dl className="context-meter-details-grid">
          <dt>Model</dt>
          <dd>{usageModelLabel}</dd>
          <dt>Input</dt>
          <dd>{Number(activeUsage.inputTokens || 0).toLocaleString()} tokens</dd>
          <dt>Output</dt>
          <dd>{Number(activeUsage.outputTokens || 0).toLocaleString()} tokens</dd>
          <dt>Total</dt>
          <dd>{Number(activeUsage.totalTokens || 0).toLocaleString()} tokens</dd>
          <dt>Source</dt>
          <dd>{usageSourceLabel}</dd>
        </dl>
      </div>
    </div>
  ) : null;

  return (
    <>
      <style>{chatStyles}</style>
      {performanceText && (
        <PerformancePlayer
          personalityId={personality.id}
          text={performanceText}
          voiceProfile={voiceProfile}
          onClose={() => setPerformanceText(null)}
        />
      )}
      <div className="chat-shell">
        <div className={`chat-card${!disableNeuronMap3d && neuralActivity > 0.4 ? " neural-active" : ""}`}>
          <div className="chat-header">
            <div className="chat-header-top">
              <h3>
                <span className="header-avatar-wrap">
                  {personality.moodState && (
                    <span
                      className="mood-dot"
                      title={emotionSpectrum.displayLabel}
                      style={{
                        background: emotionSpectrum.zone.accent,
                        "--mood-dot-glow": emotionSpectrum.zone.glow,
                      }}
                    />
                  )}
                  <AvatarCore
                    size="compact"
                    valence={indicatorMood.valence}
                    arousal={indicatorMood.arousal}
                    phase={livePhase}
                    speaking={avatarSpeaking}
                    mode={activeMode || "scientist"}
                    personalitySeed={`${personality.id}:${personality.name}:${personality.creativeContext || "default"}`}
                    expressionProfile={personality.expressionProfile}
                    expressionPreset={personality.expressionProfile?.preset || "auto"}
                    neuralActivity={neuralActivity}
                    activitySpike={activitySpike}
                    preResponseState={preResponseState}
                    speechEnergy={speechEnergy}
                    imageUrl={personality?.avatarImageUrl || ""}
                  />
                  <span>{personality.name}</span>
                </span>
              </h3>
              <button type="button" className="debug-toggle" onClick={() => setDebugMode((value) => !value)}>
                {debugMode ? "Hide Debug" : "Show Debug"}
              </button>
              <button type="button" className="debug-toggle" onClick={() => setSysObserverOpen((v) => !v)} style={{ marginLeft: 6 }}>
                {sysObserverOpen ? "Hide System" : "⬡ System"}
              </button>
            </div>
            <p>{personality.description}</p>
            {personality.moodState && (
              <div className="mood-bar">
                <span
                  className="mood-zone-badge"
                  style={{
                    background: emotionSpectrum.zone.accent + "22",
                    color: emotionSpectrum.zone.accent,
                    border: `1px solid ${emotionSpectrum.zone.accent}55`,
                  }}
                >
                  {emotionSpectrum.zone.label}
                </span>
                <span className="mood-emotion-label">{emotionSpectrum.displayLabel}</span>
                <div className="mood-vad-pair">
                  <div className="mood-vad-stat">
                    <span className="mood-vad-label">V</span>
                    <span className="mood-vad-value">{(indicatorMood.valence >= 0 ? "+" : "") + Number(indicatorMood.valence || 0).toFixed(2)}</span>
                  </div>
                  <div className="mood-vad-stat">
                    <span className="mood-vad-label">A</span>
                    <span className="mood-vad-value">{(indicatorMood.arousal >= 0 ? "+" : "") + Number(indicatorMood.arousal || 0).toFixed(2)}</span>
                  </div>
                </div>
                {emotionDriftPath && (
                  <svg className="mood-drift-svg" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
                    <line x1="0" y1="12" x2="100" y2="12" stroke="rgba(0,180,255,0.18)" strokeWidth="1" strokeDasharray="2 2" />
                    <polyline
                      points={emotionDriftPath}
                      fill="none"
                      stroke={emotionSpectrum.zone.accent}
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </div>
            )}
          </div>

          {personality && (
            <>
              <VisionCapture
                frames={visionFrames}
                onFramesChange={setVisionFrames}
                personaId={personality.id}
                personaName={personality.name}
                identityProfileRevision={identityProfileRevision}
                autoMemoryEnabled={autoVisualMemoryEnabled}
                contextMessage={visualMemoryContext}
              />
              <VisualMemoryPanel
                key={personality.id}
                frames={visionFrames}
                personalityId={personality.id}
                onIdentityProfileChange={() => setIdentityProfileRevision((revision) => revision + 1)}
                autoMemoryEnabled={autoVisualMemoryEnabled}
                onAutoMemoryChange={setAutoVisualMemoryEnabled}
              />
            </>
          )}

          {/* Right rail: avatar panel above Quick Voice */}
          <div className="chat-side-column">
          <div className={`voice-panel${voicePanelExpanded ? "" : " voice-panel-collapsed"}`}>
            <div className="voice-panel-header">
              <div className="voice-panel-label">
          {sysObserverOpen && (
            <div className="sys-observer">
              <div className="sys-observer-inner">
                <div className="sys-observer-grid">

                  {/* LLM */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">LLM</div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">model</span>
                      <span className="sys-observer-value" title={activeUsage?.model || "unknown"}>
                        {activeUsage?.model ? activeUsage.model.split("/").pop() : "—"}
                      </span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">tokens in</span>
                      <span className="sys-observer-value">{activeUsage ? Number(activeUsage.inputTokens || 0).toLocaleString() : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">tokens out</span>
                      <span className="sys-observer-value">{activeUsage ? Number(activeUsage.outputTokens || 0).toLocaleString() : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">source</span>
                      <span className="sys-observer-value">{activeUsage?.source === "provider" ? "provider" : "estimate"}</span>
                    </div>
                  </div>

                  {/* Prompt Budget */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">Prompt Budget</div>
                    {(() => {
                      const budget = displayDebug?.prompt?.promptBudget;
                      const util = budget ? Math.round((budget.utilization || 0) * 100) : null;
                      const fillColor = util == null ? "#4ade80" : util >= 90 ? "#fb7185" : util >= 75 ? "#fbbf24" : "#4ade80";
                      return budget ? (
                        <>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">chars used</span>
                            <span className="sys-observer-value">{Number(budget.charCount || 0).toLocaleString()} / {Number(budget.charBudget || 0).toLocaleString()}</span>
                          </div>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">~tokens</span>
                            <span className="sys-observer-value">{Number(budget.approxTokens || 0).toLocaleString()}</span>
                          </div>
                          <div className="sys-observer-bar-wrap">
                            <div className="sys-observer-bar-track">
                              <div className="sys-observer-bar-fill" style={{ width: `${util}%`, background: fillColor }} />
                            </div>
                            <div className="sys-observer-bar-label">{util}% utilized</div>
                          </div>
                        </>
                      ) : <span className="sys-observer-label">No prompt data yet</span>;
                    })()}
                  </div>

                  {/* Memory */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">Memory</div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">embeddings</span>
                      {displayDebug?.flags?.embeddingsConfigured === false ? (
                        <span className="sys-observer-status warn">disabled</span>
                      ) : displayDebug?.flags?.embeddingsConfigured === true ? (
                        <span className="sys-observer-status ok">active</span>
                      ) : (
                        <span className="sys-observer-status off">unknown</span>
                      )}
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">injected</span>
                      <span className="sys-observer-value">{displayDebug?.memoryInjected ? displayDebug.memoryInjected.length : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">user memories</span>
                      <span className="sys-observer-value">{displayDebug?.userMemoryRetrieved ? displayDebug.userMemoryRetrieved.length : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">conflicts</span>
                      <span className="sys-observer-value">{displayDebug?.memoryConflicts ? displayDebug.memoryConflicts.length : "—"}</span>
                    </div>
                  </div>

                  {/* Mood Adjudication */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">Mood Adjudication</div>
                    {(() => {
                      const adj = displayDebug?.mood?.adjudication;
                      const runtime = displayDebug?.mood?.runtime;
                      return adj ? (
                        <>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">method</span>
                            <span className="sys-observer-value">{String(adj.method || adj.source || "vad-decay")}</span>
                          </div>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">Δ valence</span>
                            <span className="sys-observer-value">
                              {Number.isFinite(adj.delta?.valence) ? (adj.delta.valence >= 0 ? "+" : "") + adj.delta.valence.toFixed(3) : "—"}
                            </span>
                          </div>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">Δ arousal</span>
                            <span className="sys-observer-value">
                              {Number.isFinite(adj.delta?.arousal) ? (adj.delta.arousal >= 0 ? "+" : "") + adj.delta.arousal.toFixed(3) : "—"}
                            </span>
                          </div>
                          {runtime != null && (
                            <div className="sys-observer-row">
                              <span className="sys-observer-label">runtime</span>
                              <span className="sys-observer-value">{String(runtime)}</span>
                            </div>
                          )}
                        </>
                      ) : <span className="sys-observer-label">No adjudication data yet</span>;
                    })()}
                  </div>

                  {/* Persona State Monitor */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">Live State Monitor</div>
                    {(() => {
                      const runtime = displayDebug?.stateRuntime;
                      const snapshot = runtime?.snapshot;
                      const directives = runtime?.directives;
                      const stability = Number(runtime?.stabilityIndex);
                      const channels = [
                        { key: "intoxication", label: "intoxication", value: Number(snapshot?.intoxication || 0), hue: "#ff9f43" },
                        { key: "fatigue", label: "fatigue", value: Number(snapshot?.fatigue || 0), hue: "#feca57" },
                        { key: "agitation", label: "agitation", value: Number(snapshot?.agitation || 0), hue: "#ff6b6b" },
                        { key: "focus", label: "focus", value: Number(snapshot?.focus || 0), hue: "#2ed573" },
                      ];

                      function Sparkline({ dataKey, hue }) {
                        const pts = stateDriftHistory.map((e) => e[dataKey] ?? 0);
                        if (pts.length < 2) return null;
                        const w = 60, h = 14, pad = 1;
                        const xs = pts.map((_, i) => pad + (i / (pts.length - 1)) * (w - pad * 2));
                        const ys = pts.map((v) => pad + (1 - Math.max(0, Math.min(1, v))) * (h - pad * 2));
                        const d = xs.map((x, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
                        return (
                          <svg width={w} height={h} style={{ display: "block", flexShrink: 0, opacity: 0.85 }}>
                            <polyline points={pts.map((v, i) => `${xs[i].toFixed(1)},${ys[i].toFixed(1)}`).join(" ")} fill="none" stroke={hue} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
                          </svg>
                        );
                      }

                      if (!snapshot) {
                        return <span className="sys-observer-label">No state runtime data yet. Enable a channel and send a message.</span>;
                      }

                      return (
                        <>
                          {channels.map((item) => (
                            <div key={item.key} style={{ marginBottom: "6px" }}>
                              <div className="sys-observer-row" style={{ marginBottom: "2px" }}>
                                <span className="sys-observer-label">{item.label}</span>
                                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                  <Sparkline dataKey={item.key} hue={item.hue} />
                                  <span className="sys-observer-value">{Math.round(Math.max(0, Math.min(1, item.value)) * 100)}%</span>
                                </div>
                              </div>
                              <div className="sys-observer-bar-track">
                                <div
                                  className="sys-observer-bar-fill"
                                  style={{
                                    width: `${Math.round(Math.max(0, Math.min(1, item.value)) * 100)}%`,
                                    background: item.hue,
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                          <div style={{ marginTop: "8px", borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: "6px" }}>
                            <div className="sys-observer-row">
                              <span className="sys-observer-label">stability index</span>
                              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <Sparkline dataKey="stabilityIndex" hue="#a29bfe" />
                                <span className="sys-observer-value">{Number.isFinite(stability) ? `${Math.round(Math.max(0, Math.min(1, stability)) * 100)}%` : "—"}</span>
                              </div>
                            </div>
                            {[
                              { k: "coherencePenalty", label: "coherence penalty" },
                              { k: "fragmentation", label: "fragmentation" },
                              { k: "interruptions", label: "interruptions" },
                              { k: "tangentChance", label: "tangent chance" },
                              { k: "fillerRate", label: "filler rate" },
                              { k: "impulseBurpChance", label: "burp impulse" },
                            ].map(({ k, label }) => {
                              const val = Number(directives?.[k]);
                              return (
                                <div className="sys-observer-row" key={k}>
                                  <span className="sys-observer-label">{label}</span>
                                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                    <Sparkline dataKey={k} hue="#74b9ff" />
                                    <span className="sys-observer-value">{Number.isFinite(val) ? `${Math.round(Math.max(0, Math.min(1, val)) * 100)}%` : "—"}</span>
                                  </div>
                                </div>
                              );
                            })}
                            {stateDriftHistory.length > 0 && (
                              <div className="sys-observer-row" style={{ marginTop: "4px" }}>
                                <span className="sys-observer-label" style={{ opacity: 0.5 }}>turns tracked</span>
                                <span className="sys-observer-value" style={{ opacity: 0.5 }}>{stateDriftHistory.length}</span>
                              </div>
                            )}
                          </div>
                        </>
                      );
                    })()}
                  </div>

                  {/* TTS */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">TTS</div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">engine</span>
                      <span className="sys-observer-value">{voiceTelemetry ? String(voiceTelemetry.chosenEngine || "—") : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">requested</span>
                      <span className="sys-observer-value">{voiceTelemetry ? String(voiceTelemetry.requestedRaw || voiceTelemetry.requested || "auto") : "—"}</span>
                    </div>
                    <div className="sys-observer-row">
                      <span className="sys-observer-label">fallback</span>
                      {voiceTelemetry ? (
                        voiceTelemetry.fallbackUsed ? (
                          <span className="sys-observer-status warn">from {String(voiceTelemetry.fallbackFrom || "primary")}</span>
                        ) : (
                          <span className="sys-observer-status ok">none</span>
                        )
                      ) : <span className="sys-observer-value">—</span>}
                    </div>
                    {voiceTelemetry?.fallbackUsed && voiceTelemetry.fallbackReason ? (
                      <div className="sys-observer-row">
                        <span className="sys-observer-label">reason</span>
                        <span className="sys-observer-value" title={String(voiceTelemetry.fallbackReason)}>
                          {String(voiceTelemetry.fallbackReason).slice(0, 24)}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Rate Limit */}
                  <div className="sys-observer-card">
                    <div className="sys-observer-card-title">Rate Limit</div>
                    {(() => {
                      const rl = displayDebug?.rateLimit;
                      return rl ? (
                        <>
                          <div className="sys-observer-row">
                            <span className="sys-observer-label">hit</span>
                            {rl.hit ? <span className="sys-observer-status warn">yes</span> : <span className="sys-observer-status ok">no</span>}
                          </div>
                          {rl.retryAttempted ? (
                            <div className="sys-observer-row">
                              <span className="sys-observer-label">retry</span>
                              {rl.retrySucceeded ? <span className="sys-observer-status ok">ok</span> : <span className="sys-observer-status warn">failed</span>}
                            </div>
                          ) : null}
                          {rl.fallbackDelivered ? (
                            <div className="sys-observer-row">
                              <span className="sys-observer-label">fallback</span>
                              <span className="sys-observer-status warn">delivered</span>
                            </div>
                          ) : null}
                        </>
                      ) : <span className="sys-observer-label">No rate limit events</span>;
                    })()}
                  </div>

                </div>
              </div>
            </div>
          )}
                <span className="voice-panel-dot" />
                QUICK VOICE
              </div>
              <span className={`voice-provider-badge ${providerBadge.tone}`.trim()}>{providerBadge.label}</span>
              <button
                type="button"
                className="voice-panel-toggle"
                aria-expanded={voicePanelExpanded}
                onClick={() => setVoicePanelExpanded((value) => !value)}
              >
                {voicePanelExpanded ? "Hide" : "Show"}
              </button>
              {voicePanelExpanded && (
                <button type="button" className="voice-open-lab" onClick={onOpenVoiceLab}>
                  ⚗ Full Voice Lab
                </button>
              )}
            </div>

            <div className="voice-panel-body" style={{ display: voicePanelExpanded ? undefined : "none" }}>

            <div className="voice-toggles">
              <label className="voice-toggle">
                <input
                  type="checkbox"
                  checked={voiceProfile.enabled}
                  onChange={(event) => updateVoiceField("enabled", event.target.checked)}
                />
                <span className="voice-toggle-track" />
                <span className="voice-toggle-label">Voice playback</span>
              </label>
              <label className="voice-toggle">
                <input
                  type="checkbox"
                  checked={voiceProfile.autoplay}
                  onChange={(event) => updateVoiceField("autoplay", event.target.checked)}
                />
                <span className="voice-toggle-track" />
                <span className="voice-toggle-label">Auto-play replies</span>
              </label>
            </div>

            <div className="voice-selector">
              <label htmlFor="voice-engine-select">Engine:</label>
              <select
                id="voice-engine-select"
                value={voiceProfile.engine || "auto"}
                onChange={(event) => updateVoiceField("engine", normalizeVoiceEngineForDebug(event.target.value))}
                style={{ marginBottom: 6 }}
              >
                {TTS_DEBUG_PROVIDER_LOCK ? (
                  <>
                    <option value="auto">{TTS_DISABLE_KOKORO ? "Auto (cartesia only)" : "Auto (cartesia → kokoro)"}</option>
                    {TTS_DISABLE_KOKORO ? null : <option value="kokoro">Kokoro (local, free)</option>}
                    <option value="openvoice">OpenVoice v2 (cloned voice)</option>
                    <option value="sopro">Sopro (chat clone)</option>
                    <option value="cartesia">Cartesia</option>
                  </>
                ) : (
                  <>
                    <option value="auto">Auto (server default)</option>
                    <option value="cloud">Cloud (OpenAI)</option>
                    {TTS_DISABLE_KOKORO ? null : <option value="kokoro">Kokoro (local, free)</option>}
                    <option value="piper">Piper (local)</option>
                    <option value="openvoice">OpenVoice v2 (cloned voice)</option>
                    <option value="sopro">Sopro (chat clone)</option>
                    <option value="elevenlabs">ElevenLabs</option>
                    <option value="cartesia">Cartesia</option>
                    <option value="fish">Fish Audio</option>
                  </>
                )}
              </select>
              {voiceProfile.engine === "openvoice" ? (
                <p id="voice-quick-select" style={{ margin: "4px 0 0", fontSize: "0.78rem", lineHeight: 1.45, color: "#88ecff" }}>
                  Uses the Clone Voice clip from Voice Lab. The first line can take a few minutes on this machine.
                </p>
              ) : null}
              {voiceProfile.engine === "sopro" ? (
                <p id="voice-quick-select" style={{ margin: "4px 0 0", fontSize: "0.78rem", lineHeight: 1.45, color: "#88ecff" }}>
                  Chat replies clone the WAV already stored in Voice Lab. Live call keeps its current voice. A failed line falls back to Piper.
                </p>
              ) : null}
              {voiceProfile.engine === "fish" ? (
                <p style={{ margin: "4px 0 0", fontSize: "0.78rem", lineHeight: 1.45, color: "#88ecff" }}>
                  Uses the Fish Audio key from Settings. Leave the voice blank to keep the saved voice. The model stays s2.1-pro-free.
                </p>
              ) : null}
              {voiceProfile.engine === "openvoice" || voiceProfile.engine === "sopro" ? null : <label htmlFor="voice-quick-select">Voice:</label>}
              {voiceProfile.engine === "openvoice" || voiceProfile.engine === "sopro" ? null : voiceProfile.engine === "kokoro" ? (
                <select
                  id="voice-quick-select"
                  value={voiceProfile.kokoroVoice || "af_heart"}
                  onChange={(event) => updateVoiceField("kokoroVoice", event.target.value)}
                >
                  <option value="af_heart">af_heart — warm female</option>
                  <option value="af_nova">af_nova — energetic female</option>
                  <option value="af_sarah">af_sarah — casual female</option>
                  <option value="af_sky">af_sky — light female</option>
                  <option value="am_adam">am_adam — warm male</option>
                  <option value="am_onyx">am_onyx — deep male</option>
                  <option value="am_michael">am_michael — mid male</option>
                  <option value="bf_alice">bf_alice — British female</option>
                  <option value="bf_emma">bf_emma — expressive British female</option>
                  <option value="bm_george">bm_george — engaging British male</option>
                  <option value="bm_lewis">bm_lewis — calm British male</option>
                </select>
              ) : voiceProfile.engine === "cartesia" || (TTS_DEBUG_PROVIDER_LOCK && voiceProfile.engine === "auto") ? (
                <>
                  <select
                    id="voice-quick-select"
                    value={selectedCartesiaVoiceOption}
                    onChange={(event) => {
                      const nextValue = String(event.target.value || "");
                      if (nextValue === CUSTOM_CARTESIA_VOICE_OPTION) {
                        if (!String(voiceProfile.cartesiaVoiceId || "").trim()) {
                          updateVoiceField("cartesiaVoiceId", "");
                        }
                        return;
                      }
                      updateVoiceField("cartesiaVoiceId", nextValue);
                    }}
                  >
                    {cartesiaVoiceOptions.map((voice) => (
                      <option key={voice.id} value={voice.id}>{voice.label}</option>
                    ))}
                    {/* If the saved voice is not in the fetched list, show it explicitly */}
                    {voiceProfile.cartesiaVoiceId &&
                      !cartesiaVoiceOptions.some((v) => v.id === voiceProfile.cartesiaVoiceId) ? (
                      <option value={voiceProfile.cartesiaVoiceId}>
                        {voiceProfile.cartesiaVoiceId} (saved)
                      </option>
                    ) : null}
                    <option value={CUSTOM_CARTESIA_VOICE_OPTION}>Custom voice ID...</option>
                  </select>
                  {selectedCartesiaVoiceOption === CUSTOM_CARTESIA_VOICE_OPTION ? (
                    <input
                      type="text"
                      placeholder="Cartesia voice ID (UUID)"
                      value={voiceProfile.cartesiaVoiceId || ""}
                      onChange={(event) => updateVoiceField("cartesiaVoiceId", event.target.value)}
                      style={{ marginTop: 8, fontFamily: "monospace", fontSize: "0.78rem", padding: "4px 8px", borderRadius: "6px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(0,234,255,0.2)", color: "#88ecff", width: "100%", boxSizing: "border-box" }}
                    />
                  ) : null}
                </>
              ) : voiceProfile.engine === "piper" ? (
                <>
                  <select
                    id="voice-quick-select"
                    value={voiceProfile.piperModelPath || ""}
                    onChange={(event) => handleQuickPiperVoiceChange(event.target.value)}
                    disabled={piperVoices.length === 0}
                  >
                    <option value="">
                      {piperVoices.length ? "Select a Piper voice" : "No Piper voices installed"}
                    </option>
                    {piperVoices.map((voice) => (
                      <option key={voice.path} value={voice.path}>
                        {formatQuickPiperLabel(voice)}
                      </option>
                    ))}
                  </select>
                  {piperVoiceNote ? (
                    <p style={{ margin: "4px 0 0", fontSize: "0.78rem", lineHeight: 1.45, color: "#88ecff" }}>
                      {piperVoiceNote}
                    </p>
                  ) : null}
                </>
              ) : voiceProfile.engine === "elevenlabs" ? (
                <>
                  <select
                    id="voice-quick-select"
                    value={selectedElevenLabsVoiceOption}
                    onChange={(event) => {
                      const nextValue = String(event.target.value || "");
                      if (nextValue === CUSTOM_ELEVENLABS_VOICE_OPTION) {
                        if (!String(voiceProfile.elevenLabsVoiceId || "").trim()) {
                          updateVoiceField("elevenLabsVoiceId", "");
                        }
                        return;
                      }
                      updateVoiceField("elevenLabsVoiceId", nextValue);
                    }}
                  >
                    {elevenLabsVoiceOptions.map((voice) => (
                      <option key={voice.id} value={voice.id}>{voice.label}</option>
                    ))}
                    {voiceProfile.elevenLabsVoiceId &&
                      !elevenLabsVoiceOptions.some((v) => v.id === voiceProfile.elevenLabsVoiceId) ? (
                      <option value={voiceProfile.elevenLabsVoiceId}>
                        {voiceProfile.elevenLabsVoiceId} (saved)
                      </option>
                    ) : null}
                    <option value={CUSTOM_ELEVENLABS_VOICE_OPTION}>Custom voice ID...</option>
                  </select>
                  {selectedElevenLabsVoiceOption === CUSTOM_ELEVENLABS_VOICE_OPTION ? (
                    <input
                      type="text"
                      placeholder="ElevenLabs voice ID"
                      value={voiceProfile.elevenLabsVoiceId || ""}
                      onChange={(event) => updateVoiceField("elevenLabsVoiceId", event.target.value)}
                      style={{ marginTop: 8, fontFamily: "monospace", fontSize: "0.78rem", padding: "4px 8px", borderRadius: "6px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(0,234,255,0.2)", color: "#88ecff", width: "100%", boxSizing: "border-box" }}
                    />
                  ) : null}
                  <label htmlFor="elevenlabs-model-select" style={{ display: "block", marginTop: 8 }}>Model:</label>
                  <select
                    id="elevenlabs-model-select"
                    value={selectedElevenLabsModelOption}
                    onChange={(event) => {
                      const nextValue = String(event.target.value || "");
                      if (nextValue === CUSTOM_ELEVENLABS_MODEL_OPTION) {
                        if (!String(voiceProfile.elevenLabsModel || "").trim()) {
                          updateVoiceField("elevenLabsModel", "");
                        }
                        return;
                      }
                      updateVoiceField("elevenLabsModel", nextValue);
                    }}
                  >
                    {elevenLabsModelOptions.map((model) => (
                      <option key={model.id} value={model.id}>{model.label}</option>
                    ))}
                    {voiceProfile.elevenLabsModel &&
                      !elevenLabsModelOptions.some((m) => m.id === voiceProfile.elevenLabsModel) ? (
                      <option value={voiceProfile.elevenLabsModel}>
                        {voiceProfile.elevenLabsModel} (saved)
                      </option>
                    ) : null}
                    <option value={CUSTOM_ELEVENLABS_MODEL_OPTION}>Custom model...</option>
                  </select>
                  {selectedElevenLabsModelOption === CUSTOM_ELEVENLABS_MODEL_OPTION ? (
                    <input
                      type="text"
                      placeholder="ElevenLabs model ID"
                      value={voiceProfile.elevenLabsModel || ""}
                      onChange={(event) => updateVoiceField("elevenLabsModel", event.target.value)}
                      style={{ marginTop: 8, fontFamily: "monospace", fontSize: "0.78rem", padding: "4px 8px", borderRadius: "6px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(0,234,255,0.2)", color: "#88ecff", width: "100%", boxSizing: "border-box" }}
                    />
                  ) : null}
                </>
              ) : voiceProfile.engine === "fish" ? (
                <>
                  <input
                    id="voice-quick-select"
                    type="text"
                    placeholder="109e27449de94aa5bcc1e44857d0563b"
                    value={voiceProfile.fishReferenceId || ""}
                    onChange={(event) => updateVoiceField("fishReferenceId", event.target.value)}
                    onBlur={(event) => attachFishReferenceId(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                    style={{ fontFamily: "monospace", fontSize: "0.78rem", padding: "4px 8px", borderRadius: "6px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(0,234,255,0.2)", color: "#88ecff", width: "100%", boxSizing: "border-box" }}
                  />
                  <small style={{ display: "block", marginTop: 6, opacity: 0.75 }}>
                    Saved on this character. Leave blank to use the Settings voice.
                  </small>
                </>
              ) : (
                <select
                  id="voice-quick-select"
                  value={voiceProfile.providerVoice || "alloy"}
                  onChange={(event) => updateVoiceField("providerVoice", event.target.value)}
                >
                  <option value="alloy">Alloy — neutral, balanced</option>
                  <option value="echo">Echo — steady, expressive</option>
                  <option value="fable">Fable — warm, engaging</option>
                  <option value="onyx">Onyx — deep, authoritative</option>
                  <option value="nova">Nova — bright, dynamic</option>
                  <option value="shimmer">Shimmer — crisp, energetic</option>
                  <option value="ash">Ash — measured</option>
                  <option value="sage">Sage — calm female</option>
                </select>
              )}
            </div>

            <div className="voice-actions">
              <button
                type="button"
                  className="voice-btn"
                  onClick={() => void generateAudio(latestAssistantSpeechText)}
                disabled={isGeneratingAudio || !latestAssistantMessage}
              >
                {isGeneratingAudio ? "Generating…" : "▶ Play Latest Reply"}
              </button>
              <button type="button" className="voice-btn sec" onClick={stopSpeaking}>
                ■ Stop
              </button>
              <button type="button" className="voice-btn sec" onClick={handleSaveVoiceProfile}>
                {isSavingVoice ? "Saving…" : "✦ Save Quick Voice"}
              </button>
            </div>

            {voiceTelemetry?.emotionFrame ? (
              <div className="voice-telemetry">
                Voice emotion: {String(voiceTelemetry.emotionFrame.displayLabel || "Neutral")} | Zone:
                {` ${String(voiceTelemetry.emotionFrame.zone?.label || "Green Zone")}`} | Intensity:
                {` ${Math.round(Number(voiceTelemetry.emotionFrame.intensity || 0) * 100)}%`}
              </div>
            ) : null}

            {voiceTelemetry ? (
              <div className="voice-telemetry">
                TTS engine: {String(voiceTelemetry.requestedRaw || voiceTelemetry.requested || "auto")}
                {voiceTelemetry.requestedCoerced ? ` -> ${String(voiceTelemetry.requested || "auto")}` : ""}
                {` -> ${String(voiceTelemetry.chosenEngine || "unknown")}`}
                {voiceTelemetry.fallbackUsed
                  ? ` (fallback from ${String(voiceTelemetry.fallbackFrom || "primary")})`
                  : ""}
                {voiceTelemetry.fallbackUsed && voiceTelemetry.fallbackReason
                  ? ` | reason: ${String(voiceTelemetry.fallbackReason)}`
                  : ""}
                {Array.isArray(voiceTelemetry.attemptedEngines) && voiceTelemetry.attemptedEngines.length > 0
                  ? ` | attempts: ${voiceTelemetry.attemptedEngines.map((item) => String(item || "").trim()).filter(Boolean).join(" -> ")}`
                  : ""}
              </div>
            ) : null}

            {voiceTelemetry?.expressiveText ? (
              <div className="expressive-speech">
                <span className="expressive-speech-label">voice rendering</span>
                {String(voiceTelemetry.expressiveText)}
              </div>
            ) : null}

            {activePersonalityEvents.length > 0 ? (
              <div className="personality-events" role="status" aria-live="polite">
                {activePersonalityEvents.map((event) => {
                  const eventTypeClass = event.type === "voice-tag" ? "voice-tag" : "catchphrase";
                  const label = event.type === "voice-tag"
                    ? "voice tag"
                    : event.spoken
                      ? "spoken phrase"
                      : "overlay phrase";
                  const text = event.text || event.tag;

                  return (
                    <div key={event.key} className={`personality-event-chip ${eventTypeClass}`}>
                      <span className="personality-event-label">{label}</span>
                      <span className="personality-event-text">&ldquo;{text}&rdquo;</span>
                      {Number(event.count || 1) > 1 ? (
                        <span className="personality-event-count">x{Number(event.count)}</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* src is assigned by the playback effect, not this prop. A React src write reloads the file and the opening words never play. The live-call element is owned the same way. */}
            <audio
                id="voxis-audio-player"
                ref={audioRef}
                preload="auto"
                className={audioUrl ? "audio-player" : "audio-player audio-player-parked"}
                controls={Boolean(audioUrl)}
                aria-hidden={audioUrl ? undefined : true}
                onPlay={() => {
                  if (audioRef.current?.__voxisPriming) return;
                  if (new URLSearchParams(window.location.search).get("debug") === "audio") {
                    const el = audioRef.current;
                    console.info("[VOXIS AUDIO] playback started", { currentTime: el?.currentTime, duration: el?.duration, readyState: el?.readyState, networkState: el?.networkState });
                  }
                  const ticket = playbackTicketRef.current;
                  if (ticket) {
                    settlePlaybackStarted(
                      speechSessionRef.current,
                      ticket.generation,
                      ticket.id,
                    );
                  }
                  setIsAudioPlaying(true);
                  const el = audioRef.current;
                  if (el && el.currentTime > 0.05) {
                    armSfxSchedule(el);
                  } else if (el) {
                    setTimeout(() => {
                      if (audioRef.current && !sfxArmedRef.current) {
                        armSfxSchedule(audioRef.current);
                      }
                    }, 80);
                  }
                }}
                onPlaying={() => {
                  if (audioRef.current?.__voxisPriming) return;
                  const el = audioRef.current;
                  if (new URLSearchParams(window.location.search).get("debug") === "audio") {
                    console.info("[VOXIS AUDIO] playback audible", { currentTime: el?.currentTime, duration: el?.duration, readyState: el?.readyState });
                    window.requestAnimationFrame(() => {
                      const frame = audioRef.current;
                      console.info("[VOXIS AUDIO] playback frame", { currentTime: frame?.currentTime, duration: frame?.duration });
                    });
                  }
                  armSfxSchedule(el);
                }}
                onLoadedMetadata={() => {
                  const el = audioRef.current;
                  if (!el || el.__voxisPriming) return;
                  rebuildSfxSchedule(el);
                  if (sfxArmedRef.current) {
                    sweepArmedSfx(el);
                  }
                }}
                onPause={() => {
                  if (audioRef.current?.__voxisPriming) return;
                  if (phonePlaybackAdapterRef.current?.isPlaying()) {
                    return;
                  }
                  setIsAudioPlaying(false);
                }}
                onEnded={handleAudioEnded}
                onError={() => {
                  const el = audioRef.current;
                  if (el instanceof HTMLAudioElement && el.__voxisPriming) return;
                  const current = String(audioUrlRef.current || "");
                  if (!current || !(el instanceof HTMLAudioElement)) return;
                  const loaded = String(el.currentSrc || el.src || "");
                  if (!loaded || loaded !== current) return;
                  if (new URLSearchParams(window.location.search).get("debug") === "audio") {
                    console.error("[VOXIS AUDIO] media error", { code: el.error?.code, message: el.error?.message, currentTime: el.currentTime, duration: el.duration, readyState: el.readyState, networkState: el.networkState });
                  }
                  const failedTicket = playbackTicketRef.current;
                  if (failedTicket && failedTicket.generation === speechSessionRef.current.generation) {
                    const session = speechSessionRef.current;
                    if (session.currentId === failedTicket.id) session.currentId = null;
                    const retry = requeueUnfinished(session, failedTicket.generation, failedTicket.id, { fromReconcile: true });
                    const failedClip = speechAudioByIdRef.current.get(failedTicket.id);
                    if (failedClip?.url) releaseClipUrlLater(failedClip.url);
                    speechAudioByIdRef.current.delete(failedTicket.id);
                    playbackTicketRef.current = null;
                    streamPlaybackActiveRef.current = false;
                    if (retry) {
                      void processStreamingSentenceQueue();
                      return;
                    }
                  }
                  streamPlaybackActiveRef.current = false;
                  playbackTicketRef.current = null;
                  onStatus?.({ type: "info", message: "Playback did not start or the audio stream failed. Press Play to retry." });
        setIsAudioPlaying(false);
                }}
              />

            {audioUrl ? (
              <div className="speed-control">
                <span className="speed-control-label">speed</span>
                {[0.75, 1, 1.25, 1.5].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`speed-btn${speechPlaybackRate === rate ? " active" : ""}`}
                    onClick={() => handlePlaybackRateChange(rate)}
                  >
                    {rate}×
                  </button>
                ))}
                {currentAudioIsCached && (
                  <span
                    title="Served from local cache (no backend TTS call — free & instant)"
                    style={{
                      marginLeft: 8,
                      fontSize: '0.58rem',
                      padding: '1px 6px 1px 5px',
                      borderRadius: 999,
                      background: 'rgba(0, 220, 130, 0.15)',
                      color: '#0f0',
                      border: '1px solid rgba(0, 255, 130, 0.35)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      fontWeight: 600,
                      userSelect: 'none',
                    }}
                  >
                    <span
                      style={{
                        width: 5,
                        height: 5,
                        background: '#0f0',
                        borderRadius: '50%',
                        boxShadow: '0 0 4px #0f0',
                        display: 'inline-block',
                      }}
                    />
                    cached
                  </span>
                )}
              </div>
            ) : null}
            </div>
          </div>

          <NeuralCore
            personality={personality}
            mode={activeMode || "scientist"}
            latestDebug={displayDebug}
            displayedMood={indicatorMood}
            livePhase={livePhase}
            liveSeq={liveSeq}
            performanceTier={performanceTier}
            voiceNarrationEnabled={Boolean(neuralProfile?.voiceNarrationEnabled)}
            allowThreeD={!disableNeuronMap3d}
            defaultLayoutView={disableNeuronMap3d}
            onActivityUpdate={handleBrainActivity}
            onUpdateMemory={handleNeuralMemoryUpdate}
            onOpenPersonaEditor={handleOpenEditorTarget}
          />
          <div className="avatar-panel">
            <div className={`avatar-panel-orb${neuralActivity > 0.45 ? " thinking-tilt" : ""}`}>
              <AvatarCore
                size="large"
                valence={indicatorMood.valence}
                arousal={indicatorMood.arousal}
                phase={livePhase}
                speaking={avatarSpeaking}
                mode={activeMode || "scientist"}
                personalitySeed={`${personality.id}:${personality.name}:${personality.creativeContext || "default"}`}
                expressionProfile={personality.expressionProfile}
                expressionPreset={personality.expressionProfile?.preset || "auto"}
                neuralActivity={neuralActivity}
                activitySpike={activitySpike}
                preResponseState={preResponseState}
                speechEnergy={speechEnergy}
                imageUrl={personality?.avatarImageUrl || ""}
              />
            </div>
            <div className="avatar-panel-name">{personality.name}</div>
            <div className="avatar-panel-mood">
              <span
                className={`avatar-panel-zone-pill${zoneShiftActive ? " zone-shift" : ""}`}
                style={{
                  "--zone-border": emotionSpectrum.zone.border,
                  "--zone-text": emotionSpectrum.zone.text,
                  "--zone-glow": emotionSpectrum.zone.glow,
                  "--zone-surface": emotionSpectrum.zone.surface,
                }}
              >
                {emotionSpectrum.zone.label}
              </span>
              <span className="avatar-panel-emotion">{emotionSpectrum.displayLabel}</span>
              <div className="avatar-panel-spectrum">
                <div className="avatar-panel-spectrum-track">
                  <span
                    className={`avatar-panel-spectrum-marker${zoneShiftActive ? " zone-shift" : ""}`}
                    style={{
                      left: `${Math.round(((emotionSpectrum.normalized.valence + 1) / 2) * 100)}%`,
                      "--zone-accent": emotionSpectrum.zone.accent,
                      "--zone-glow": emotionSpectrum.zone.glow,
                    }}
                  />
                </div>
                <div className="avatar-panel-intensity">
                  Intensity {Math.round(emotionSpectrum.intensity * 100)}%
                </div>
                <div className="avatar-panel-drift">
                  <div className="avatar-panel-drift-label">Emotional Drift</div>
                  <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
                    <line className="avatar-panel-drift-axis" x1="0" y1="12" x2="100" y2="12" />
                    {emotionDriftPath ? <polyline className="avatar-panel-drift-line" points={emotionDriftPath} /> : null}
                  </svg>
                </div>
              </div>
            </div>
            <div className="avatar-panel-divider" />
            <div className="avatar-panel-stats">
              <div className="avatar-panel-stat">
                <div className="avatar-panel-stat-label">Valence</div>
                <div className="avatar-panel-bar-track">
                  <div
                    className="avatar-panel-bar-fill"
                    style={{
                      width: `${Math.round((Number(indicatorMood.valence || 0) + 1) / 2 * 100)}%`,
                      background: "linear-gradient(90deg, #00d4ff, #4ade80)",
                    }}
                  />
                </div>
              </div>
              <div className="avatar-panel-stat">
                <div className="avatar-panel-stat-label">Arousal</div>
                <div className="avatar-panel-bar-track">
                  <div
                    className="avatar-panel-bar-fill"
                    style={{
                      width: `${Math.round(Math.abs(Number(indicatorMood.arousal || 0)) * 100)}%`,
                      background: "linear-gradient(90deg, #9b59ff, #ff2d78)",
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="avatar-panel-phase">
              <span className={`avatar-panel-phase-badge${livePhase ? " active" : ""}`}>
                {livePhase || "idle"}
              </span>
            </div>
          </div>
          </div>

          <div className="message-list" ref={messageListRef} onScroll={handleMessageListScroll}>
            {performanceTier !== "light" ? (
              <svg className="chat-neural-bg" viewBox="0 0 100 100" preserveAspectRatio="none">
                <line x1="48" y1="40" x2="24" y2="20" className={neuralSignal.memoryActive ? "active" : ""} />
                <line x1="48" y1="40" x2="78" y2="24" className={neuralSignal.intentActive ? "active" : ""} />
                <line x1="48" y1="40" x2="72" y2="72" className={neuralSignal.identityActive ? "active" : ""} />
                <line x1="48" y1="40" x2="22" y2="70" className={Math.abs(neuralSignal.valence) > 0.2 ? "active" : ""} />

                <circle cx="48" cy="40" r={2.4 + Math.abs(neuralSignal.arousal) * (performanceTier === "full" ? 2.2 : 1.5)} />
                <circle cx="24" cy="20" r="1.6" />
                <circle cx="78" cy="24" r="1.7" />
                <circle cx="72" cy="72" r="1.5" />
                <circle cx="22" cy="70" r="1.5" />
              </svg>
            ) : null}

            {isLoadingMessages ? (
              <div className="empty-chat">Loading persisted conversation history...</div>
            ) : renderedMessages.length ? (
              <>
                {renderedMessages.map((message, index) => (
                  <div key={`${message.role}-${index}`} className={`message-bubble ${message.role}${message.live ? " live" : ""}`}>
                    <span className="message-role">
                      {message.role === "assistant" ? personality.name : "You"}
                    </span>
                    {message.live ? (
                      <>
                        <span className="live-phase">{message.phase || "processing"}</span>
                        <DriveReadList reads={message.driveReads} live />
                        {activeMode === "scientist"
                          ? message.content || "Thinking..."
                          : stripSfxCues(message.displayContent || message.content || "")
                            || message.displayContent
                            || message.content
                            || "Thinking..."}
                      </>
                    ) : message.role === "assistant" ? (
                      (() => {
                        const formatted = getAssistantDisplayContent(message, activeMode);
                        const canPerform = !message.live && Boolean(message.isPerformanceOutput || isEPF(message.content));
                        return (
                          <>
                            <DriveReadList reads={message.driveReads} />
                            <div className="assistant-normal-main">{formatted.main}</div>
                            {formatted.nextQuestions ? (
                              <div className="assistant-next-questions">
                                <strong>Next Questions</strong>
                                {formatted.nextQuestions}
                              </div>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void generateAudio(getAssistantSpeechContent(message))}
                              disabled={isGeneratingAudio || !voiceProfile.enabled}
                              title="Replay this response"
                              style={{
                                marginTop: "6px",
                                padding: "2px 7px",
                                borderRadius: "999px",
                                border: "1px solid rgba(0,180,255,0.2)",
                                background: "rgba(0,180,255,0.06)",
                                color: "#8fdfff",
                                fontWeight: 700,
                                fontSize: "0.62rem",
                                letterSpacing: "0.06em",
                                textTransform: "uppercase",
                                cursor: isGeneratingAudio || !voiceProfile.enabled ? "not-allowed" : "pointer",
                                opacity: isGeneratingAudio || !voiceProfile.enabled ? 0.5 : 1,
                              }}
                            >
                              Replay
                            </button>
                            {lastMessageSfx.length > 0 && (
                              <span style={{ marginLeft: 8, fontSize: '0.65rem', opacity: 0.75, verticalAlign: 'middle' }}>
                                🔊 {lastMessageSfx.map((e, i) => (e.tag || e)).join(' ')}
                              </span>
                            )}
                            {canPerform && (
                              <button
                                type="button"
                                style={{
                                  marginTop: "10px",
                                  padding: "6px 14px",
                                  borderRadius: "999px",
                                  border: "1px solid rgba(0,234,255,0.30)",
                                  background: "rgba(0,234,255,0.08)",
                                  color: "#00eaff",
                                  fontWeight: 800,
                                  fontSize: "0.75rem",
                                  letterSpacing: "0.12em",
                                  textTransform: "uppercase",
                                  cursor: "pointer",
                                }}
                                onClick={() => setPerformanceText(message.content)}
                              >
                                ▶ Perform
                              </button>
                            )}
                          </>
                        );
                      })()
                    ) : (
                      message.content
                    )}
                    {debugMode && message.role === "assistant" && message.debug ? (
                      (() => {
                        const lensSummary = getResponseLensSummary(message.debug);
                        return (
                          <>
                            {lensSummary ? (
                              <div className="debug-summary">
                                <span className="debug-summary-title">{lensSummary.title}</span>
                                <p className="debug-summary-body">{lensSummary.body}</p>
                                <div className="debug-summary-meta">
                                  {lensSummary.chips.map((chip) => (
                                    <span key={chip} className="debug-summary-chip">{chip}</span>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                            <pre className="debug-panel">{JSON.stringify(message.debug, null, 2)}</pre>
                          </>
                        );
                      })()
                    ) : null}
                  </div>
                ))}
              </>
            ) : (
              <div className="empty-chat">
                No conversation yet. Send the first message and Voxis will inject the stored
                system prompt plus the recent message history into the LLM request.
              </div>
            )}
          </div>

          <form
            className={`composer${isDragging ? " dragging" : ""}${activeUsage ? " has-context-meter" : ""}`}
            onSubmit={handleSubmit}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {contextMeter}
            {isLiveCallActive ? (
              <div className="live-call-hud">
                <div className="live-call-hud-head">
                  <div className={`live-call-status state-${liveCallStateClass}`}>Live Call: {liveCallStatusLabel}</div>
                  <div className={`live-call-bars state-${liveCallStateClass}`} aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                  <button
                    type="button"
                    className={`live-call-mute-btn ${liveCallMuted ? "muted" : ""}`}
                    onClick={toggleLiveCallMute}
                    aria-pressed={liveCallMuted}
                    aria-label={liveCallMuted ? "Unmute live-call listening" : "Mute live-call listening"}
                    title={liveCallMuted ? "Unmute live-call listening" : "Mute live-call listening"}
                  >
                    {liveCallMuted ? "Unmute" : "Mute"}
                  </button>
                </div>
              </div>
            ) : null}
            <div className="composer-input-wrap">
              <textarea
                placeholder={`Message ${personality.name}...`}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
              />
              <div className="composer-actions">
                <button
                  type="button"
                  className={`composer-icon-btn voice-input-btn ${isVoiceInputActive ? "recording" : ""}`}
                  onClick={toggleRecording}
                  title={isVoiceInputActive ? "End voice input" : "Start voice input"}
                  aria-label={isVoiceInputActive ? "End voice input" : "Start voice input"}
                >
                  {isVoiceInputActive ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 21l5.7-5.7" />
                      <path d="M15.3 15.3l5.7 5.7" />
                      <path d="M16.4 8.6a9 9 0 0 0-8.8 0l-2.2-2.2a12 12 0 0 1 13.2 0z" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.33 1.78.62 2.61a2 2 0 0 1-.45 2.11L8 9.73a16 16 0 0 0 6.27 6.27l1.29-1.28a2 2 0 0 1 2.11-.45c.83.29 1.71.5 2.61.62A2 2 0 0 1 22 16.92z" />
                    </svg>
                  )}
                </button>
                <div
                  ref={reactorRef}
                  className={`live-call-reactor ${isLiveCallActive ? `active state-${liveCallStateClass}` : "state-idle"}`}
                >
                  <span className="live-call-reactor-core" aria-hidden="true" />
                  <span className="live-call-reactor-ring" aria-hidden="true" />
                  <button
                    type="button"
                    className={`composer-icon-btn live-call-btn ${isLiveCallActive ? "live-call-active" : ""}`}
                    onClick={toggleLiveCall}
                    title={isLiveCallActive ? "End live call" : "Start live call"}
                    aria-label={isLiveCallActive ? "End live call" : "Start live call"}
                  >
                    {isLiveCallActive ? (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M4 12a8 8 0 0 1 16 0" />
                        <path d="M6 16v-4a2 2 0 0 1 2-2h1v6H8a2 2 0 0 1-2-2z" />
                        <path d="M18 16v-4a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2z" />
                        <path d="M10.5 19a2 2 0 0 0 3 0" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M4 12a8 8 0 0 1 16 0" />
                        <path d="M6 16v-4a2 2 0 0 1 2-2h1v6H8a2 2 0 0 1-2-2z" />
                        <path d="M18 16v-4a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2z" />
                        <path d="M12 12v5" />
                      </svg>
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  className="composer-icon-btn attach-btn"
                  onClick={handleFileButtonClick}
                  title="Attach file"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.csv,.json,.xml,.html,.htm,.log,.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,text/plain,text/csv,application/json"
                  style={{ display: "none" }}
                  onChange={handleFileSelect}
                />
              </div>
              {attachedFile && (
                <div className="composer-file-preview">
                  <span className="composer-file-preview-name">{attachedFile.name}</span>
                  <button
                    type="button"
                    className="composer-file-preview-remove"
                    onClick={handleRemoveFile}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
            <button type="submit" disabled={isSending || (!draft.trim() && !attachedFile)}>
              {isSending ? "Sending..." : "Send"}
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
