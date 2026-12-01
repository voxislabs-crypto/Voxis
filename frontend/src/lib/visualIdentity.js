export const FACE_DESCRIPTOR_SIZE = 128;
export const REQUIRED_SELF_SAMPLES = 3;
export const MAX_SELF_MATCH_DISTANCE = 0.42;
const MODEL_URL = "/models/face-api";

let faceApiPromise;

export function normalizeDescriptor(value) {
  if (!Array.isArray(value) || value.length !== FACE_DESCRIPTOR_SIZE) return null;
  const descriptor = value.map(Number);
  if (descriptor.some((item) => !Number.isFinite(item) || item < -2 || item > 2)) return null;
  return descriptor;
}

function euclideanDistance(left, right) {
  let sum = 0;
  for (let index = 0; index < FACE_DESCRIPTOR_SIZE; index += 1) {
    const difference = left[index] - right[index];
    sum += difference * difference;
  }
  return Math.sqrt(sum);
}

export function classifyFaceDescriptors(detections, samples) {
  const validSamples = Array.isArray(samples)
    ? samples.map((sample) => normalizeDescriptor(sample?.descriptor)).filter(Boolean)
    : [];
  const validDetections = Array.isArray(detections)
    ? detections
      .map((detection) => ({
        descriptor: normalizeDescriptor(detection?.descriptor),
        box: detection?.box,
      }))
      .filter((detection) => detection.descriptor && detection.box)
    : [];

  if (validSamples.length < REQUIRED_SELF_SAMPLES || validDetections.length === 0) {
    return {
      subject: "unknown",
      matchedBox: null,
      faceCount: validDetections.length,
      otherFaceCount: validDetections.length,
    };
  }

  const matches = validDetections.filter((detection) => {
    const nearestDistance = Math.min(
      ...validSamples.map((sample) => euclideanDistance(detection.descriptor, sample)),
    );
    return nearestDistance <= MAX_SELF_MATCH_DISTANCE;
  });

  if (matches.length !== 1) {
    return {
      subject: "unknown",
      matchedBox: null,
      faceCount: validDetections.length,
      otherFaceCount: validDetections.length,
    };
  }

  const { box } = matches[0];
  return {
    subject: "self",
    matchedBox: {
      x: Number(box.x),
      y: Number(box.y),
      width: Number(box.width),
      height: Number(box.height),
    },
    faceCount: validDetections.length,
    otherFaceCount: validDetections.length - 1,
  };
}

async function loadFaceApi() {
  if (!faceApiPromise) {
    faceApiPromise = import("@vladmandic/face-api")
      .then(async (faceapi) => {
        await Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
        ]);
        return faceapi;
      })
      .catch((error) => {
        faceApiPromise = null;
        throw error;
      });
  }
  return faceApiPromise;
}

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not decode the camera frame for local face matching."));
    image.src = source;
  });
}

export async function extractFaceDescriptors(imageSource) {
  if (typeof imageSource !== "string" || !imageSource.startsWith("data:image/jpeg;base64,")) {
    throw new Error("Local face matching requires a captured JPEG frame.");
  }

  const [faceapi, image] = await Promise.all([
    loadFaceApi(),
    loadImage(imageSource),
  ]);
  const detections = await faceapi
    .detectAllFaces(
      image,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.7 }),
    )
    .withFaceLandmarks(true)
    .withFaceDescriptors();

  return detections.map((detection) => ({
    descriptor: Array.from(detection.descriptor),
    score: Number(detection.detection.score),
    box: {
      x: Number(detection.detection.box.x),
      y: Number(detection.detection.box.y),
      width: Number(detection.detection.box.width),
      height: Number(detection.detection.box.height),
      imageWidth: image.naturalWidth,
      imageHeight: image.naturalHeight,
    },
  }));
}

export async function extractEnrollmentDescriptor(imageSource) {
  const detections = await extractFaceDescriptors(imageSource);
  if (detections.length !== 1) {
    throw new Error("Enrollment needs a clear frame with exactly one visible face.");
  }

  const [detection] = detections;
  if (
    detection.score < 0.75
    || detection.box.width < 90
    || detection.box.height < 90
  ) {
    throw new Error("Move closer and use a well-lit, front-facing frame before enrolling.");
  }
  return detection.descriptor;
}

export async function identifySelfInFrame(imageSource, samples) {
  if (!Array.isArray(samples) || samples.length < REQUIRED_SELF_SAMPLES) {
    return classifyFaceDescriptors([], samples);
  }

  const detections = await extractFaceDescriptors(imageSource);
  const imageWidth = detections[0]?.box.imageWidth || 1;
  const imageHeight = detections[0]?.box.imageHeight || 1;
  const classification = classifyFaceDescriptors(
    detections.map(({ descriptor, box }) => ({
      descriptor,
      box: {
        x: box.x / imageWidth,
        y: box.y / imageHeight,
        width: box.width / imageWidth,
        height: box.height / imageHeight,
      },
    })),
    samples,
  );
  return classification;
}
