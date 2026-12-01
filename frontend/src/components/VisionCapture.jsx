import { useEffect, useLayoutEffect, useRef, useState } from "react";
import VisionHud from "./VisionHud.jsx";
import { evaluateVisionFrame, selectVisionFrames } from "../lib/visionFrameQuality.js";
import { useAuthFetch } from "../hooks/useAuthFetch.js";
import { identifySelfInFrame, REQUIRED_SELF_SAMPLES } from "../lib/visualIdentity.js";

const MOTION_SAMPLE_MS = 250;
const MOTION_THRESHOLD = 0.035;
const MOTION_HOLD_MS = 2500;
const FRAME_INTERVAL_MS = 1000;
const AUTO_MEMORY_INTERVAL_MS = 30_000;
const FRAME_TTL_MS = 45_000;
const MAX_PENDING_FRAMES = 3;
const DETECTION_WIDTH = 64;
const DETECTION_HEIGHT = 48;
const QUALITY_WIDTH = 96;
const QUALITY_HEIGHT = 72;
const FRAME_QUALITY_UNAVAILABLE = {
  classification: "ACCEPTED_WITH_WARNING",
  score: null,
  warnings: ["Quality check unavailable."],
  fingerprint: [],
};

export default function VisionCapture({
  frames,
  onFramesChange,
  personaId,
  personaName,
  identityProfileRevision = 0,
  autoMemoryEnabled = false,
  contextMessage = "",
}) {
  const authFetch = useAuthFetch();
  const [cameraState, setCameraState] = useState("off");
  const [error, setError] = useState("");
  const [events, setEvents] = useState([]);
  const [isStarting, setIsStarting] = useState(false);
  const [identitySamples, setIdentitySamples] = useState([]);
  const videoRef = useRef(null);
  const motionCanvasRef = useRef(null);
  const frameCanvasRef = useRef(null);
  const qualityCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const previousLumaRef = useRef(null);
  const consecutiveMotionRef = useRef(0);
  const motionUntilRef = useRef(0);
  const lastFrameAtRef = useRef(0);
  const framesRef = useRef(frames);
  const onFramesChangeRef = useRef(onFramesChange);
  const mountedRef = useRef(true);
  const previousCameraStateRef = useRef("off");
  const startingRef = useRef(false);
  const activePersonaRef = useRef(personaId);
  const motionDetectedAtRef = useRef(null);
  const captureInProgressRef = useRef(false);
  const autoMemoryInFlightRef = useRef(false);
  const lastAutoMemoryAtRef = useRef(0);
  const contextMessageRef = useRef(contextMessage);

  useEffect(() => {
    framesRef.current = frames;
  }, [frames]);

  useEffect(() => {
    onFramesChangeRef.current = onFramesChange;
  }, [onFramesChange]);

  useEffect(() => {
    contextMessageRef.current = contextMessage;
  }, [contextMessage]);

  useEffect(() => {
    let cancelled = false;
    setIdentitySamples([]);
    if (!personaId) return undefined;

    authFetch(`/api/visual-memory/identity?personalityId=${encodeURIComponent(personaId)}`)
      .then(async (response) => {
        let payload;
        try {
          payload = await response.json();
        } catch (requestError) {
          throw new Error(`Visual identity server returned invalid JSON (${response.status}).`, {
            cause: requestError,
          });
        }
        if (!response.ok) {
          throw new Error(payload.error || `Visual identity request failed (${response.status}).`);
        }
        if (!Array.isArray(payload.samples)) {
          throw new Error("Visual identity server returned an invalid profile.");
        }
        if (!cancelled) setIdentitySamples(payload.samples);
      })
      .catch((requestError) => {
        if (!cancelled) {
          setIdentitySamples([]);
          recordEvent(`Local identity profile unavailable: ${requestError.message}`);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authFetch, identityProfileRevision, personaId]);

  useLayoutEffect(() => {
    if (activePersonaRef.current === personaId) {
      return;
    }

    activePersonaRef.current = personaId;
    stopCamera();
    publishFrames([]);
    setEvents([]);
  }, [personaId]);

  function publishFrames(nextFrames) {
    framesRef.current = nextFrames;
    onFramesChangeRef.current(nextFrames);
  }

  function recordEvent(label) {
    setEvents((current) => [
      ...current,
      { id: `${Date.now()}-${Math.random()}`, timestamp: Date.now(), label },
    ].slice(-12));
  }

  async function submitAutomaticVisualEvent(dataUrl, localIdentity) {
    if (!autoMemoryEnabled || autoMemoryInFlightRef.current) return;
    autoMemoryInFlightRef.current = true;
    try {
      const response = await authFetch("/api/visual-memory/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          personalityId: personaId,
          backgroundConsent: true,
          frame: dataUrl,
          localIdentity,
          context: String(contextMessageRef.current || "").slice(0, 500),
        }),
      });
      let payload;
      try {
        payload = await response.json();
      } catch (requestError) {
        throw new Error(`Visual memory server returned invalid JSON (${response.status}).`, {
          cause: requestError,
        });
      }
      if (!response.ok) {
        throw new Error(payload.error || `Automatic visual-memory request failed (${response.status}).`);
      }
      if (mountedRef.current) {
        if (payload.saved) {
          recordEvent("High-confidence visual event saved as text; source frame discarded");
          window.dispatchEvent(new CustomEvent("voxis-visual-memory-saved", {
            detail: { personalityId: personaId },
          }));
        } else {
          recordEvent("No high-confidence visual event; source frame discarded");
        }
      }
    } catch (requestError) {
      if (mountedRef.current) {
        recordEvent(`Automatic visual memory failed: ${requestError.message}`);
      }
    } finally {
      autoMemoryInFlightRef.current = false;
    }
  }

  function stopCamera({ errorMessage = "", eventLabel = "" } = {}) {
    const wasActive = previousCameraStateRef.current !== "off";
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    previousLumaRef.current = null;
    consecutiveMotionRef.current = 0;
    motionUntilRef.current = 0;
    lastFrameAtRef.current = 0;
    lastAutoMemoryAtRef.current = 0;
    motionDetectedAtRef.current = null;
    publishFrames([]);
    setError(errorMessage);
    setCameraState(errorMessage ? "error" : "off");
    if (eventLabel) {
      recordEvent(eventLabel);
    } else if (wasActive) {
      recordEvent("Camera stopped");
    }
  }

  async function startCamera() {
    if (startingRef.current || streamRef.current) {
      return;
    }

    setError("");

    if (!navigator.mediaDevices?.getUserMedia) {
      stopCamera({
        errorMessage: "This browser cannot access a webcam. Use HTTPS or localhost and a supported browser.",
        eventLabel: "Camera unavailable",
      });
      return;
    }

    startingRef.current = true;
    setIsStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      });

      if (!mountedRef.current) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }

      streamRef.current = stream;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener(
          "ended",
          () => stopCamera({
            errorMessage: "The camera disconnected or its permission was revoked. Reconnect it and arm Vision again.",
            eventLabel: "Camera disconnected",
          }),
          { once: true },
        );
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      publishFrames([]);
      setCameraState("armed");
      recordEvent("Camera armed · local motion detection");
    } catch (cameraError) {
      stopCamera({
        errorMessage: cameraError.message || "Could not start the webcam.",
        eventLabel: "Camera access failed",
      });
    } finally {
      startingRef.current = false;
      if (mountedRef.current) {
        setIsStarting(false);
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
      }
    };
  }, []);

  useEffect(() => {
    if (cameraState !== "armed" && cameraState !== "motion") {
      return undefined;
    }

    const timer = window.setInterval(async () => {
      if (!mountedRef.current || captureInProgressRef.current) {
        return;
      }
      const video = videoRef.current;
      const motionCanvas = motionCanvasRef.current;
      const frameCanvas = frameCanvasRef.current;
      if (
        (cameraState !== "armed" && cameraState !== "motion") ||
        !video ||
        video.readyState < 2 ||
        !motionCanvas ||
        !frameCanvas
      ) {
        return;
      }

      const motionContext = motionCanvas.getContext("2d", { willReadFrequently: true });
      if (!motionContext) {
        stopCamera({
          errorMessage: "The browser could not initialize local motion detection.",
          eventLabel: "Motion detection failed",
        });
        return;
      }

      motionContext.drawImage(video, 0, 0, DETECTION_WIDTH, DETECTION_HEIGHT);
      const rgba = motionContext.getImageData(0, 0, DETECTION_WIDTH, DETECTION_HEIGHT).data;
      const luma = new Uint8Array(DETECTION_WIDTH * DETECTION_HEIGHT);
      let changedPixels = 0;

      for (let index = 0; index < luma.length; index += 1) {
        const pixelIndex = index * 4;
        const value = Math.round(
          rgba[pixelIndex] * 0.299 + rgba[pixelIndex + 1] * 0.587 + rgba[pixelIndex + 2] * 0.114,
        );
        luma[index] = value;
        if (
          previousLumaRef.current &&
          Math.abs(value - previousLumaRef.current[index]) > 24
        ) {
          changedPixels += 1;
        }
      }

      const previousLuma = previousLumaRef.current;
      previousLumaRef.current = luma;
      const now = Date.now();

      if (previousLuma) {
        const changedRatio = changedPixels / luma.length;
        consecutiveMotionRef.current =
          changedRatio >= MOTION_THRESHOLD ? consecutiveMotionRef.current + 1 : 0;
        if (consecutiveMotionRef.current >= 2) {
          motionUntilRef.current = now + MOTION_HOLD_MS;
        }
      }

      const motionDetected = now < motionUntilRef.current;
      const nextState = motionDetected ? "motion" : "armed";
      if (motionDetected && motionDetectedAtRef.current === null) {
        motionDetectedAtRef.current = now;
        recordEvent("Motion detected locally");
      } else if (!motionDetected) {
        motionDetectedAtRef.current = null;
      }
      setCameraState((current) => (current === nextState ? current : nextState));

      if (motionDetected && now - lastFrameAtRef.current >= FRAME_INTERVAL_MS) {
        captureInProgressRef.current = true;
        try {
        const captureStartedAt = performance.now();
        const sourceWidth = video.videoWidth;
        const sourceHeight = video.videoHeight;
        if (sourceWidth > 0 && sourceHeight > 0) {
          const targetWidth = Math.min(640, sourceWidth);
          const targetHeight = Math.round((targetWidth * sourceHeight) / sourceWidth);
          frameCanvas.width = targetWidth;
          frameCanvas.height = targetHeight;
          const frameContext = frameCanvas.getContext("2d");
          if (!frameContext) {
            stopCamera({
              errorMessage: "The browser could not capture a webcam frame.",
              eventLabel: "Frame capture failed",
            });
            return;
          }

          frameContext.drawImage(video, 0, 0, targetWidth, targetHeight);
          let dataUrl;
          try {
            dataUrl = frameCanvas.toDataURL("image/jpeg", 0.5);
          } catch (captureError) {
            stopCamera({
              errorMessage: captureError.message || "The browser could not encode a webcam frame.",
              eventLabel: "Frame encoding failed",
            });
            return;
          }
          let localIdentity = null;
          if (identitySamples.length >= REQUIRED_SELF_SAMPLES) {
            try {
              const identity = await identifySelfInFrame(dataUrl, identitySamples);
              if (identity.subject === "self") {
                localIdentity = identity;
                recordEvent("Enrolled user matched locally; other faces remain unidentified");
              }
            } catch (identityError) {
              recordEvent(`Local face matching unavailable: ${identityError.message}`);
            }
          }
          const captureDurationMs = performance.now() - captureStartedAt;
          const qualityStartedAt = performance.now();
          let quality = FRAME_QUALITY_UNAVAILABLE;
          try {
            const qualityCanvas = qualityCanvasRef.current;
            const qualityContext = qualityCanvas?.getContext("2d", { willReadFrequently: true });
            if (qualityCanvas && qualityContext) {
              qualityContext.drawImage(frameCanvas, 0, 0, QUALITY_WIDTH, QUALITY_HEIGHT);
              quality = evaluateVisionFrame(
                qualityContext.getImageData(0, 0, QUALITY_WIDTH, QUALITY_HEIGHT),
              );
            }
          } catch {
            recordEvent("Frame quality check unavailable; frame retained");
          }
          const qualityDurationMs = performance.now() - qualityStartedAt;
          const capturedAt = Date.now();
          const nextFrames = [
            ...framesRef.current.filter((frame) => now - frame.capturedAt < FRAME_TTL_MS),
            {
              id: String(capturedAt),
              dataUrl,
              localIdentity,
              capturedAt,
              motionDetectedAt: motionDetectedAtRef.current,
              motionToCaptureMs: motionDetectedAtRef.current === null
                ? null
                : Math.max(0, capturedAt - motionDetectedAtRef.current),
              captureDurationMs: Math.round(captureDurationMs),
              qualityDurationMs: Math.round(qualityDurationMs),
              quality,
            },
          ].slice(-MAX_PENDING_FRAMES);
          lastFrameAtRef.current = now;
          publishFrames(nextFrames);
          if (autoMemoryEnabled && now - lastAutoMemoryAtRef.current >= AUTO_MEMORY_INTERVAL_MS) {
            lastAutoMemoryAtRef.current = now;
            void submitAutomaticVisualEvent(dataUrl, localIdentity);
          }
          const qualityMessage = quality.warnings.length > 0
            ? quality.warnings.join(", ").toLowerCase()
            : quality.classification === "ACCEPTED"
              ? "looks good"
              : "could not be evaluated";
          recordEvent(
            `Frame queued ${Math.round(capturedAt - (motionDetectedAtRef.current ?? capturedAt))} ms after motion · ${qualityMessage} · encode ${Math.round(captureDurationMs)} ms / check ${Math.round(qualityDurationMs)} ms`,
          );
          if (framesRef.current.length === 1) {
            recordEvent("Visual context queued for chat");
          }
        }
        } finally {
          captureInProgressRef.current = false;
        }
      }
    }, MOTION_SAMPLE_MS);

    return () => window.clearInterval(timer);
  }, [authFetch, autoMemoryEnabled, cameraState, identitySamples, personaId]);

  useEffect(() => {
    if (frames.length === 0) {
      return;
    }

    const timer = window.setInterval(() => {
      if (!mountedRef.current) {
        return;
      }
      const now = Date.now();
      const freshFrames = framesRef.current.filter(
        (frame) => now - frame.capturedAt < FRAME_TTL_MS,
      );
      if (freshFrames.length !== framesRef.current.length) {
        publishFrames(freshFrames);
      }
    }, 5000);

    return () => window.clearInterval(timer);
  }, [frames.length]);

  useEffect(() => {
    previousCameraStateRef.current = cameraState;
  }, [cameraState]);

  const visionSelection = selectVisionFrames(frames, MAX_PENDING_FRAMES);

  return (
    <>
      <VisionHud
        cameraState={cameraState}
        error={error}
        videoRef={videoRef}
        frames={frames}
        frameStatuses={visionSelection.frameStatuses}
        events={events}
        personaName={personaName}
        isStarting={isStarting}
        onStart={() => void startCamera()}
        onStop={() => stopCamera()}
        onClearFrames={() => {
          publishFrames([]);
          recordEvent("Retained frames cleared");
        }}
      />
      <canvas ref={motionCanvasRef} width={DETECTION_WIDTH} height={DETECTION_HEIGHT} style={{ display: "none" }} />
      <canvas ref={frameCanvasRef} style={{ display: "none" }} />
      <canvas ref={qualityCanvasRef} width={QUALITY_WIDTH} height={QUALITY_HEIGHT} style={{ display: "none" }} />
    </>
  );
}
