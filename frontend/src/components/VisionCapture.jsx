import { useEffect, useLayoutEffect, useRef, useState } from "react";
import VisionHud from "./VisionHud.jsx";

const MOTION_SAMPLE_MS = 250;
const MOTION_THRESHOLD = 0.035;
const MOTION_HOLD_MS = 2500;
const FRAME_INTERVAL_MS = 1000;
const FRAME_TTL_MS = 45_000;
const MAX_PENDING_FRAMES = 3;
const DETECTION_WIDTH = 64;
const DETECTION_HEIGHT = 48;

export default function VisionCapture({ frames, onFramesChange, personaId, personaName }) {
  const [cameraState, setCameraState] = useState("off");
  const [error, setError] = useState("");
  const [events, setEvents] = useState([]);
  const [isStarting, setIsStarting] = useState(false);
  const videoRef = useRef(null);
  const motionCanvasRef = useRef(null);
  const frameCanvasRef = useRef(null);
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

  useEffect(() => {
    framesRef.current = frames;
  }, [frames]);

  useEffect(() => {
    onFramesChangeRef.current = onFramesChange;
  }, [onFramesChange]);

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
    if (cameraState === "off") {
      return undefined;
    }

    const timer = window.setInterval(() => {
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
      setCameraState((current) => (current === nextState ? current : nextState));

      if (motionDetected && now - lastFrameAtRef.current >= FRAME_INTERVAL_MS) {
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
          const nextFrames = [
            ...framesRef.current.filter((frame) => now - frame.capturedAt < FRAME_TTL_MS),
            { dataUrl, capturedAt: now },
          ].slice(-MAX_PENDING_FRAMES);
          lastFrameAtRef.current = now;
          publishFrames(nextFrames);
          recordEvent(`Frame captured · ${nextFrames.length}/${MAX_PENDING_FRAMES} retained`);
          if (framesRef.current.length === 1) {
            recordEvent("Visual context available for next chat");
          }
        }
      }
    }, MOTION_SAMPLE_MS);

    return () => window.clearInterval(timer);
  }, [cameraState]);

  useEffect(() => {
    if (frames.length === 0) {
      return;
    }

    const timer = window.setInterval(() => {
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
    if (cameraState === "motion" && previousCameraStateRef.current !== "motion") {
      recordEvent("Motion detected locally");
    }
    previousCameraStateRef.current = cameraState;
  }, [cameraState]);

  return (
    <>
      <VisionHud
        cameraState={cameraState}
        error={error}
        videoRef={videoRef}
        frames={frames}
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
    </>
  );
}
