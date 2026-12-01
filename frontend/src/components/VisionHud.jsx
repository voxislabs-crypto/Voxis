import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const HUD_GUTTER = 12;
const FRAME_TTL_MS = 45_000;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 260;
const MAX_WIDTH = 1120;
const MAX_HEIGHT = 820;

const styles = `
  .vision-hud,
  .vision-hud *,
  .vision-hud-launcher,
  .vision-hud-launcher * {
    box-sizing: border-box;
  }

  .vision-hud {
    --hud-bg: rgba(5, 9, 20, 0.96);
    --hud-panel: rgba(12, 17, 33, 0.86);
    --hud-edge: rgba(154, 131, 255, 0.28);
    --hud-cyan: #62e7f5;
    --hud-violet: #aa83ff;
    --hud-green: #66e4ad;
    --hud-muted: #9aa8c2;
    position: fixed;
    z-index: 1200;
    display: flex;
    flex-direction: column;
    min-width: 280px;
    min-height: 48px;
    overflow: hidden;
    border: 1px solid var(--hud-edge);
    border-radius: 17px;
    background:
      radial-gradient(ellipse at 12% 0%, rgba(114, 81, 212, 0.15), transparent 35%),
      linear-gradient(145deg, rgba(10, 15, 30, 0.98), var(--hud-bg));
    box-shadow:
      0 24px 80px rgba(0, 0, 0, 0.58),
      0 0 0 1px rgba(98, 231, 245, 0.08) inset,
      0 0 34px rgba(108, 78, 198, 0.13);
    color: #e9f1ff;
    font: 500 13px/1.4 Inter, ui-sans-serif, system-ui, sans-serif;
    backdrop-filter: blur(20px);
    transition: box-shadow 180ms ease, border-color 180ms ease;
  }

  .vision-hud[data-state="motion"] {
    border-color: rgba(102, 228, 173, 0.52);
    box-shadow:
      0 24px 80px rgba(0, 0, 0, 0.58),
      0 0 0 1px rgba(102, 228, 173, 0.12) inset,
      0 0 30px rgba(54, 206, 153, 0.13);
  }

  .vision-hud-header {
    display: flex;
    flex: 0 0 54px;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 11px 8px 16px;
    border-bottom: 1px solid rgba(165, 175, 218, 0.12);
    background: linear-gradient(90deg, rgba(101, 73, 185, 0.16), rgba(11, 17, 34, 0.56) 52%, rgba(36, 179, 199, 0.07));
  }

  .vision-hud-brand {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 11px;
  }

  .vision-hud-brand-mark {
    display: grid;
    width: 31px;
    height: 31px;
    flex: 0 0 31px;
    place-items: center;
    border: 1px solid rgba(170, 131, 255, 0.42);
    border-radius: 10px;
    background: linear-gradient(145deg, rgba(137, 95, 235, 0.3), rgba(25, 197, 211, 0.09));
    color: #d7c6ff;
    font-size: 15px;
    box-shadow: 0 0 17px rgba(157, 111, 252, 0.14);
  }

  .vision-hud-heading {
    min-width: 0;
  }

  .vision-hud-heading strong {
    display: block;
    overflow: hidden;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.13em;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .vision-hud-heading span {
    display: block;
    margin-top: 1px;
    color: var(--hud-muted);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .vision-hud-drag {
    flex: 1;
    align-self: stretch;
    cursor: grab;
    touch-action: none;
  }

  .vision-hud-drag:active {
    cursor: grabbing;
  }

  .vision-hud-controls {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 5px;
  }

  .vision-hud-state-label {
    color: #d7e2f5;
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.1em;
  }

  .vision-hud button {
    color: inherit;
    font: inherit;
  }

  .vision-hud-icon-button {
    display: grid;
    width: 32px;
    height: 32px;
    padding: 0;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 9px;
    background: transparent;
    color: #b6c1d9 !important;
    cursor: pointer;
    font-size: 17px !important;
    transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
  }

  .vision-hud-icon-button:hover {
    border-color: rgba(170, 131, 255, 0.25);
    background: rgba(170, 131, 255, 0.12);
    color: #fff !important;
  }

  .vision-hud-body {
    display: grid;
    min-height: 0;
    flex: 1 1 auto;
    grid-template-columns: minmax(0, 1fr) minmax(190px, 250px);
    gap: 11px;
    padding: 12px;
    overflow: auto;
  }

  .vision-hud-main {
    display: flex;
    min-width: 0;
    min-height: 0;
    flex-direction: column;
    gap: 9px;
  }

  .vision-hud-preview {
    position: relative;
    display: grid;
    min-height: 120px;
    flex: 1 1 auto;
    overflow: hidden;
    place-items: center;
    border: 1px solid rgba(98, 231, 245, 0.3);
    border-radius: 12px;
    background:
      linear-gradient(rgba(18, 30, 48, 0.35), rgba(5, 10, 20, 0.8)),
      radial-gradient(ellipse at 50% 40%, rgba(46, 118, 148, 0.15), transparent 72%),
      #080d18;
    box-shadow: 0 0 22px rgba(52, 200, 219, 0.08) inset;
  }

  .vision-hud-preview::after {
    position: absolute;
    inset: 8px;
    border: 1px solid rgba(193, 205, 255, 0.07);
    border-radius: 8px;
    content: "";
    pointer-events: none;
  }

  .vision-hud-preview video {
    display: block;
    width: 100%;
    height: 100%;
    min-height: 120px;
    object-fit: contain;
  }

  .vision-hud-preview img {
    display: block;
    width: 100%;
    height: 100%;
    min-height: 120px;
    object-fit: contain;
  }

  .vision-hud-preview-label {
    position: absolute;
    z-index: 1;
    top: 11px;
    left: 11px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 8px;
    border: 1px solid rgba(190, 202, 242, 0.13);
    border-radius: 7px;
    background: rgba(4, 8, 17, 0.76);
    color: #e9f1ff;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    backdrop-filter: blur(10px);
  }

  .vision-hud-preview-meta {
    position: absolute;
    z-index: 1;
    right: 10px;
    bottom: 10px;
    left: 10px;
    display: flex;
    justify-content: space-between;
    gap: 8px;
    color: #d6def0;
    font-size: 10px;
    text-shadow: 0 1px 5px #000;
  }

  .vision-hud-idle {
    padding: 18px;
    color: #aab6cd;
    text-align: center;
  }

  .vision-hud-idle b {
    display: block;
    margin-bottom: 5px;
    color: #d5ddf0;
    font-size: 13px;
  }

  .vision-hud-idle span {
    color: #8795ae;
    font-size: 11px;
  }

  .vision-hud-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
  }

  .vision-hud-action {
    min-height: 34px;
    padding: 7px 11px;
    border: 1px solid rgba(98, 231, 245, 0.3);
    border-radius: 9px;
    background: linear-gradient(135deg, rgba(43, 171, 183, 0.16), rgba(35, 88, 123, 0.13));
    color: #c9f9ff !important;
    cursor: pointer;
    font-size: 11px !important;
    font-weight: 750 !important;
    transition: background 150ms ease, transform 150ms ease;
  }

  .vision-hud-action:hover {
    transform: translateY(-1px);
    background: rgba(52, 184, 197, 0.24);
  }

  .vision-hud-action.stop {
    border-color: rgba(255, 119, 147, 0.3);
    background: rgba(193, 62, 100, 0.12);
    color: #ffc0ce !important;
  }

  .vision-hud-action:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .vision-hud-side {
    display: flex;
    min-height: 0;
    flex-direction: column;
    gap: 9px;
  }

  .vision-hud-panel {
    padding: 10px;
    border: 1px solid rgba(150, 169, 214, 0.14);
    border-radius: 11px;
    background: linear-gradient(145deg, rgba(18, 27, 47, 0.8), rgba(9, 14, 27, 0.84));
  }

  .vision-hud-panel-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
    color: #dce5f8;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.11em;
    text-transform: uppercase;
  }

  .vision-hud-status {
    display: grid;
    gap: 7px;
  }

  .vision-hud-status-row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    color: var(--hud-muted);
    font-size: 10px;
  }

  .vision-hud-status-row strong {
    overflow: hidden;
    color: #e4ecfc;
    font-size: 10px;
    font-weight: 700;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .vision-hud-state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--hud-muted);
  }

  .vision-hud-state-dot {
    width: 7px;
    height: 7px;
    flex: 0 0 7px;
    border-radius: 50%;
    background: #748097;
  }

  .vision-hud-state-dot.armed {
    background: #f0c46c;
    box-shadow: 0 0 8px rgba(240, 196, 108, 0.35);
  }

  .vision-hud-state-dot.motion {
    background: var(--hud-green);
    box-shadow: 0 0 9px rgba(102, 228, 173, 0.6);
  }

  .vision-hud-state-dot.error {
    background: #ff8296;
    box-shadow: 0 0 9px rgba(255, 130, 150, 0.55);
  }

  .vision-hud-frames {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding: 1px 1px 3px;
  }

  .vision-hud-frame {
    position: relative;
    width: 64px;
    height: 44px;
    flex: 0 0 64px;
    overflow: hidden;
    padding: 0;
    border: 1px solid rgba(149, 170, 210, 0.19);
    border-radius: 7px;
    background: #050914;
    cursor: pointer;
  }

  .vision-hud-frame[aria-pressed="true"] {
    border-color: var(--hud-cyan);
    box-shadow: 0 0 10px rgba(98, 231, 245, 0.2);
  }

  .vision-hud-frame-status {
    position: absolute;
    top: 2px;
    left: 2px;
    max-width: calc(100% - 4px);
    overflow: hidden;
    padding: 1px 3px;
    border-radius: 3px;
    background: rgba(3, 8, 18, 0.84);
    color: #b8f5e1;
    font-size: 7px;
    font-weight: 800;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .vision-hud-frame-status.warning,
  .vision-hud-frame-status.low-quality {
    color: #ffd58a;
  }

  .vision-hud-frame-status.rejected,
  .vision-hud-frame-status.duplicate {
    color: #ff9eae;
  }

  .vision-hud-frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .vision-hud-frame time {
    position: absolute;
    right: 2px;
    bottom: 2px;
    padding: 1px 3px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.78);
    color: #fff;
    font-size: 8px;
  }

  .vision-hud-empty {
    color: #8290a9;
    font-size: 10px;
  }

  .vision-hud-privacy {
    margin: 8px 0 0;
    color: #8290a9;
    font-size: 9px;
    line-height: 1.4;
  }

  .vision-hud-events {
    display: grid;
    min-height: 55px;
    max-height: 98px;
    gap: 5px;
    overflow: auto;
  }

  .vision-hud-event {
    display: grid;
    grid-template-columns: 7px 43px minmax(0, 1fr);
    align-items: center;
    gap: 6px;
    color: #b8c5dc;
    font-size: 9px;
  }

  .vision-hud-event time {
    color: #8290a9;
    font-variant-numeric: tabular-nums;
  }

  .vision-hud-event i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--hud-cyan);
  }

  .vision-hud-error {
    margin: 0;
    color: #ff9eae;
    font-size: 10px;
  }

  .vision-hud-resize {
    position: absolute;
    z-index: 2;
    right: 2px;
    bottom: 2px;
    width: 19px;
    height: 19px;
    border: 0;
    background:
      linear-gradient(135deg, transparent 48%, rgba(98, 231, 245, 0.55) 49%, rgba(98, 231, 245, 0.55) 54%, transparent 55%),
      linear-gradient(135deg, transparent 65%, rgba(170, 131, 255, 0.7) 66%, rgba(170, 131, 255, 0.7) 71%, transparent 72%);
    cursor: nwse-resize;
    touch-action: none;
  }

  .vision-hud-minimized {
    min-height: 0;
    border-radius: 13px;
  }

  .vision-hud-launcher {
    position: fixed;
    z-index: 1199;
    right: 18px;
    bottom: 18px;
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 10px 13px;
    border: 1px solid rgba(170, 131, 255, 0.42);
    border-radius: 12px;
    background: rgba(9, 14, 29, 0.94);
    box-shadow: 0 10px 34px rgba(0, 0, 0, 0.42), 0 0 22px rgba(125, 88, 213, 0.13);
    color: #e9f1ff;
    font: 700 11px/1.2 Inter, ui-sans-serif, system-ui, sans-serif;
    backdrop-filter: blur(14px);
  }

  .vision-hud-launcher button {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }

  .vision-hud-launcher button:last-child {
    margin-left: 4px;
    color: #c1ccdf;
  }

  .vision-hud-dialog-backdrop {
    position: fixed;
    z-index: 1300;
    inset: 0;
    display: grid;
    padding: 20px;
    place-items: center;
    background: rgba(2, 5, 13, 0.7);
    backdrop-filter: blur(5px);
  }

  .vision-hud-frame-dialog {
    position: relative;
    width: min(900px, 94vw);
    padding: 12px;
    border: 1px solid rgba(98, 231, 245, 0.35);
    border-radius: 14px;
    background: rgba(7, 12, 25, 0.98);
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.7);
  }

  .vision-hud-frame-dialog img {
    display: block;
    max-width: 100%;
    max-height: 72vh;
    margin: auto;
    object-fit: contain;
  }

  .vision-hud-frame-dialog p {
    margin: 8px 0 0;
    color: #aab6cd;
    font-size: 11px;
  }

  @media (max-width: 700px) {
    .vision-hud {
      min-width: 280px;
      max-height: calc(100dvh - 24px);
    }

    .vision-hud-body {
      grid-template-columns: minmax(0, 1fr);
      overflow: auto;
    }

    .vision-hud-preview {
      min-height: 160px;
      max-height: 37dvh;
    }

    .vision-hud-side {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .vision-hud-panel.events {
      grid-column: 1 / -1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .vision-hud,
    .vision-hud * {
      scroll-behavior: auto !important;
      transition-duration: 0.01ms !important;
    }
  }
`;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function getViewportSize() {
  return {
    width: Math.max(document.documentElement.clientWidth, window.innerWidth || 0),
    height: Math.max(document.documentElement.clientHeight, window.innerHeight || 0),
  };
}

function clampSize(size) {
  const viewport = getViewportSize();
  return {
    width: clamp(
      size.width,
      Math.min(MIN_WIDTH, viewport.width - 2 * HUD_GUTTER),
      Math.min(MAX_WIDTH, viewport.width - 2 * HUD_GUTTER),
    ),
    height: clamp(
      size.height,
      Math.min(MIN_HEIGHT, viewport.height - 2 * HUD_GUTTER),
      Math.min(MAX_HEIGHT, viewport.height - 2 * HUD_GUTTER),
    ),
  };
}

function clampPosition(position, size) {
  const viewport = getViewportSize();
  return {
    x: clamp(position.x, HUD_GUTTER, Math.max(HUD_GUTTER, viewport.width - size.width - HUD_GUTTER)),
    y: clamp(position.y, HUD_GUTTER, Math.max(HUD_GUTTER, viewport.height - size.height - HUD_GUTTER)),
  };
}

function getInitialSize() {
  const viewport = getViewportSize();
  return clampSize({
    width: Math.min(880, viewport.width - 2 * HUD_GUTTER),
    height: Math.min(590, viewport.height - 2 * HUD_GUTTER),
  });
}

function getInitialPosition(size) {
  const viewport = getViewportSize();
  return clampPosition({
    x: viewport.width - size.width - 22,
    y: viewport.height - size.height - 22,
  }, size);
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatRemaining(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function VisionHud({
  cameraState,
  error,
  videoRef,
  frames,
  frameStatuses = [],
  events,
  personaName,
  isStarting,
  onStart,
  onStop,
  onClearFrames,
}) {
  const initialSizeRef = useRef(null);
  if (!initialSizeRef.current) {
    initialSizeRef.current = getInitialSize();
  }
  const [size, setSize] = useState(initialSizeRef.current);
  const [position, setPosition] = useState(() => getInitialPosition(initialSizeRef.current));
  const [hidden, setHidden] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [inspectedFrame, setInspectedFrame] = useState(null);
  const dragRef = useRef(null);
  const resizeRef = useRef(null);
  const isMotion = cameraState === "motion";
  const latestFrame = frames.at(-1) || null;
  const expiringFrame = frames[0] || null;
  const retainedSeconds = expiringFrame
    ? Math.max(0, Math.ceil(FRAME_TTL_MS / 1000 - (clock - expiringFrame.capturedAt) / 1000))
    : null;
  const isOff = cameraState === "off" || cameraState === "error";
  const stateLabel = cameraState === "error" ? "ERROR" : cameraState === "off" ? "OFF" : isMotion ? "ACTIVE" : "ARMED";
  const stateClass = cameraState === "error" ? "error" : cameraState === "off" ? "" : isMotion ? "motion" : "armed";
  const frameStatusById = new Map(frameStatuses.map((item) => [item.id, item.status]));

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    function handlePointerMove(event) {
      if (dragRef.current) {
        const drag = dragRef.current;
        setPosition(clampPosition({
          x: drag.x + event.clientX - drag.startX,
          y: drag.y + event.clientY - drag.startY,
        }, size));
      } else if (resizeRef.current) {
        const resize = resizeRef.current;
        const nextSize = clampSize({
          width: resize.width + event.clientX - resize.startX,
          height: resize.height + event.clientY - resize.startY,
        });
        setSize(nextSize);
        setPosition((current) => clampPosition(current, nextSize));
      }
    }

    function handlePointerUp() {
      dragRef.current = null;
      resizeRef.current = null;
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [size]);

  useEffect(() => {
    function handleResize() {
      const nextSize = clampSize(size);
      setSize(nextSize);
      setPosition((current) => clampPosition(current, nextSize));
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [size]);

  useEffect(() => {
    if (inspectedFrame && !frames.some((frame) => frame.capturedAt === inspectedFrame.capturedAt)) {
      setInspectedFrame(null);
    }
  }, [frames, inspectedFrame]);

  function startDrag(event) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      x: position.x,
      y: position.y,
    };
  }

  function moveByKeyboard(event) {
    const directions = {
      ArrowLeft: [-24, 0],
      ArrowRight: [24, 0],
      ArrowUp: [0, -24],
      ArrowDown: [0, 24],
    };
    const delta = directions[event.key];
    if (!delta) {
      return;
    }
    event.preventDefault();
    setPosition((current) => clampPosition({
      x: current.x + delta[0],
      y: current.y + delta[1],
    }, size));
  }

  function resizeByKeyboard(event) {
    const directions = {
      ArrowLeft: [-20, 0],
      ArrowRight: [20, 0],
      ArrowUp: [0, -20],
      ArrowDown: [0, 20],
    };
    const delta = directions[event.key];
    if (!delta) {
      return;
    }
    event.preventDefault();
    const nextSize = clampSize({
      width: size.width + delta[0],
      height: size.height + delta[1],
    });
    setSize(nextSize);
    setPosition((current) => clampPosition(current, nextSize));
  }

  function startResize(event) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    resizeRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      width: size.width,
      height: size.height,
    };
  }

  const content = (
    <>
      <style>{styles}</style>
      {hidden ? (
        <div className="vision-hud-launcher">
          <span className={`vision-hud-state-dot ${stateClass}`} />
          <button type="button" onClick={() => setHidden(false)} aria-label={`Show Vision HUD, camera ${stateLabel.toLowerCase()}`}>
            Vision {stateLabel}{frames.length > 0 ? ` · ${frames.length} frame${frames.length === 1 ? "" : "s"}` : ""}
          </button>
          <button type="button" onClick={() => setHidden(false)} aria-label="Restore Vision HUD">Open</button>
        </div>
      ) : null}
      <section
        className={`vision-hud${minimized ? " vision-hud-minimized" : ""}`}
        data-state={cameraState}
        aria-label="Voxis Vision floating HUD"
        style={{
          left: position.x,
          top: position.y,
          width: size.width,
          height: minimized ? "auto" : size.height,
          display: hidden ? "none" : "flex",
        }}
      >
          <header className="vision-hud-header">
            <div className="vision-hud-brand">
              <span className="vision-hud-brand-mark" aria-hidden="true">V</span>
              <div className="vision-hud-heading">
                <strong>VOXIS VISION</strong>
                <span>Visual context → {personaName || "active persona"}</span>
              </div>
            </div>
            <div
              className="vision-hud-drag"
              onPointerDown={startDrag}
              onKeyDown={moveByKeyboard}
              tabIndex={0}
              role="button"
              aria-label="Drag Vision HUD. Use arrow keys to move."
              title="Drag to move · arrow keys also work"
            />
            <div className="vision-hud-controls">
              <span className={`vision-hud-state-dot ${stateClass}`} title={`Camera ${stateLabel.toLowerCase()}`} />
              <span className="vision-hud-state-label">{stateLabel}</span>
              <button
                type="button"
                className="vision-hud-icon-button"
                onClick={() => setMinimized((value) => !value)}
                aria-label={minimized ? "Expand Vision HUD" : "Minimize Vision HUD"}
                title={minimized ? "Expand" : "Minimize"}
              >
                {minimized ? "□" : "−"}
              </button>
              <button
                type="button"
                className="vision-hud-icon-button"
                onClick={() => setHidden(true)}
                aria-label="Hide Vision HUD without stopping the camera"
                title="Hide HUD · camera stays on"
              >
                ×
              </button>
            </div>
          </header>

          <div className="vision-hud-body" style={{ display: minimized ? "none" : "grid" }}>
              <main className="vision-hud-main">
                <div className="vision-hud-preview">
                  <video
                    ref={videoRef}
                    muted
                    playsInline
                    aria-label="Live webcam feed used by local motion detection"
                    style={{ display: isMotion ? "block" : "none" }}
                  />
                  {cameraState === "motion" ? (
                    <>
                      <span className="vision-hud-preview-label">
                        <span className="vision-hud-state-dot motion" /> LIVE · MOTION DETECTED
                      </span>
                    </>
                  ) : cameraState === "armed" ? (
                    <>
                      <div className="vision-hud-idle">
                        <b>Vision is armed</b>
                        <span>Motion detection is running locally. No live visual inference is occurring.</span>
                      </div>
                      <span className="vision-hud-preview-label">
                        <span className="vision-hud-state-dot armed" /> ARMED · WAITING FOR MOTION
                      </span>
                    </>
                  ) : (
                    <div className="vision-hud-idle">
                      <b>{cameraState === "error" ? "Camera unavailable" : "Camera is off"}</b>
                      <span>
                        {cameraState === "error"
                          ? "Resolve the camera issue, then arm Vision again."
                          : "Arm Vision to start local motion detection."}
                      </span>
                    </div>
                  )}
                  {latestFrame ? (
                    <div className="vision-hud-preview-meta">
                      <span>Latest frame · {formatTime(latestFrame.capturedAt)}</span>
                      <span>{frames.length}/{3} retained</span>
                    </div>
                  ) : null}
                </div>
                {error ? <p className="vision-hud-error" role="alert">{error}</p> : null}
                <div className="vision-hud-actions">
                  {isOff ? (
                    <button
                      type="button"
                      className="vision-hud-action"
                      onClick={onStart}
                      disabled={isStarting}
                    >
                      {isStarting ? "Requesting camera access…" : "Start Camera / Arm Vision"}
                    </button>
                  ) : (
                    <button type="button" className="vision-hud-action stop" onClick={onStop}>Stop Camera / Disarm</button>
                  )}
                  {frames.length > 0 ? (
                    <button type="button" className="vision-hud-action" onClick={onClearFrames}>Clear retained frames</button>
                  ) : null}
                </div>
              </main>

              <aside className="vision-hud-side" aria-label="Vision status and recent events">
                <section className="vision-hud-panel">
                  <div className="vision-hud-panel-title">
                    <span>Live status</span>
                    <span className={`vision-hud-state-dot ${stateClass}`} />
                  </div>
                  <div className="vision-hud-status">
                    <div className="vision-hud-status-row">
                      <span>Camera</span>
                      <strong className="vision-hud-state"><i className={`vision-hud-state-dot ${stateClass}`} />{stateLabel}</strong>
                    </div>
                    <div className="vision-hud-status-row">
                      <span>Motion detection</span>
                      <strong>{isMotion ? "Detected" : cameraState === "armed" ? "Waiting" : "Stopped"}</strong>
                    </div>
                    <div className="vision-hud-status-row">
                      <span>Retained frames</span>
                      <strong>{frames.length} / {3}</strong>
                    </div>
                    <div className="vision-hud-status-row">
                      <span>Queued chat context</span>
                      <strong>{frames.length > 0 ? "Available" : "None"}</strong>
                    </div>
                    <div className="vision-hud-status-row">
                      <span>Oldest frame expires</span>
                      <strong>{retainedSeconds === null ? "—" : formatRemaining(retainedSeconds)}</strong>
                    </div>
                    <div className="vision-hud-status-row">
                      <span>Image input support</span>
                      <strong>Not verified</strong>
                    </div>
                  </div>
                  <p className="vision-hud-privacy">
                    {frames.length > 0
                      ? "Queued frames may accompany multiple chat messages until they expire 45 seconds after capture or you clear them."
                      : "No raw video is recorded. Motion alone never triggers a persona response."}
                  </p>
                </section>

                <section className="vision-hud-panel">
                  <div className="vision-hud-panel-title">
                    <span>Recent frames</span>
                    <span>{frameStatuses.filter((item) => ["ACCEPTED", "ACCEPTED_WITH_WARNING", "LOW_QUALITY"].includes(item.status)).length}/{frames.length} selected</span>
                  </div>
                  {frames.length > 0 ? (
                    <div className="vision-hud-frames">
                      {frames.map((frame, index) => {
                        const status = frameStatusById.get(frame.id) || "NOT_SELECTED";
                        const statusLabel = status === "ACCEPTED"
                          ? "SELECTED"
                          : status === "ACCEPTED_WITH_WARNING"
                            ? "SELECTED · CHECK"
                            : status.replaceAll("_", " ");
                        return (
                        <button
                          key={frame.capturedAt}
                          type="button"
                          className="vision-hud-frame"
                          onClick={() => setInspectedFrame(frame)}
                          aria-pressed={status === "ACCEPTED" || status === "ACCEPTED_WITH_WARNING" || status === "LOW_QUALITY"}
                          aria-label={`Inspect captured frame ${index + 1}, ${statusLabel.toLowerCase()}, ${formatTime(frame.capturedAt)}${frame.quality?.warnings?.length ? `, ${frame.quality.warnings.join(", ")}` : ""}`}
                          title={`Captured ${formatTime(frame.capturedAt)} · ${statusLabel}${frame.quality?.warnings?.length ? ` · ${frame.quality.warnings.join(", ")}` : ""}`}
                        >
                          <img src={frame.dataUrl} alt="" />
                          <span className={`vision-hud-frame-status ${status.toLowerCase().replaceAll("_", "-")}`}>{statusLabel}</span>
                          <time>{formatTime(frame.capturedAt)}</time>
                        </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="vision-hud-empty">No captured frames. Frames are sampled only while motion is detected.</div>
                  )}
                </section>

                <section className="vision-hud-panel events">
                  <div className="vision-hud-panel-title">Recent vision events</div>
                  <div className="vision-hud-events" aria-live="polite">
                    {events.length > 0 ? events.slice(-5).reverse().map((item) => (
                      <div className="vision-hud-event" key={item.id}>
                        <i />
                        <time>{formatTime(item.timestamp)}</time>
                        <span>{item.label}</span>
                      </div>
                    )) : <span className="vision-hud-empty">No recent events.</span>}
                  </div>
                </section>
              </aside>
            </div>

          {!minimized ? (
            <button
              type="button"
              className="vision-hud-resize"
              onPointerDown={startResize}
              onKeyDown={resizeByKeyboard}
              title="Drag to resize · arrow keys also work"
              aria-label="Resize Vision HUD"
            />
          ) : null}
      </section>
      {inspectedFrame ? (
        <div
          className="vision-hud-dialog-backdrop"
          role="presentation"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              setInspectedFrame(null);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setInspectedFrame(null);
            }
          }}
        >
          <div className="vision-hud-frame-dialog" role="dialog" aria-modal="true" aria-label="Captured webcam frame">
            <button
              type="button"
              className="vision-hud-icon-button"
              onClick={() => setInspectedFrame(null)}
              aria-label="Close captured frame"
              style={{ position: "absolute", top: 16, right: 16, zIndex: 1 }}
            >
              ×
            </button>
            <img src={inspectedFrame.dataUrl} alt={`Webcam frame captured ${formatTime(inspectedFrame.capturedAt)}`} />
            <p>Captured {formatTime(inspectedFrame.capturedAt)} · Held in browser memory until expiry or cleared.</p>
          </div>
        </div>
      ) : null}
    </>
  );

  return createPortal(content, document.body);
}
