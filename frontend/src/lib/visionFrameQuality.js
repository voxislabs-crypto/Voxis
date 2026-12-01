const DARK_LUMA = 38;
const BRIGHT_LUMA = 218;
const EXTREME_DARK_LUMA = 8;
const EXTREME_BRIGHT_LUMA = 248;
const BLUR_VARIANCE_THRESHOLD = 18;
const DUPLICATE_DISTANCE_THRESHOLD = 4;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function evaluateVisionFrame(imageData) {
  const { data, width, height } = imageData || {};
  if (
    !data ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 3 ||
    height < 3 ||
    data.length !== width * height * 4
  ) {
    return {
      classification: "REJECTED",
      score: 0,
      warnings: ["Frame quality could not be evaluated."],
      fingerprint: [],
    };
  }

  const pixels = new Uint8Array(width * height);
  let totalLuma = 0;
  let darkPixels = 0;
  let brightPixels = 0;
  let extremePixels = 0;

  for (let index = 0; index < pixels.length; index += 1) {
    const offset = index * 4;
    const luma = Math.round(
      data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114,
    );
    pixels[index] = luma;
    totalLuma += luma;
    if (luma < DARK_LUMA) darkPixels += 1;
    if (luma > BRIGHT_LUMA) brightPixels += 1;
    if (luma < EXTREME_DARK_LUMA || luma > EXTREME_BRIGHT_LUMA) extremePixels += 1;
  }

  const meanLuma = totalLuma / pixels.length;
  let laplacianTotal = 0;
  let laplacianSquaredTotal = 0;
  let sampleCount = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      const laplacian =
        4 * pixels[index] -
        pixels[index - 1] -
        pixels[index + 1] -
        pixels[index - width] -
        pixels[index + width];
      laplacianTotal += laplacian;
      laplacianSquaredTotal += laplacian * laplacian;
      sampleCount += 1;
    }
  }

  const laplacianMean = laplacianTotal / sampleCount;
  const sharpness = Math.max(0, laplacianSquaredTotal / sampleCount - laplacianMean ** 2);
  const darkRatio = darkPixels / pixels.length;
  const brightRatio = brightPixels / pixels.length;
  const extremeRatio = extremePixels / pixels.length;
  const warnings = [];

  if (sharpness < BLUR_VARIANCE_THRESHOLD) {
    warnings.push("Somewhat blurry");
  }
  if (meanLuma < 70 || darkRatio > 0.55) {
    warnings.push("Low light");
  }
  if (meanLuma > 205 || brightRatio > 0.55) {
    warnings.push("Overexposed");
  }

  const rejected = extremeRatio > 0.985;
  if (rejected) {
    warnings.push("Nearly all pixels are clipped.");
  }
  const exposureScore = clamp(100 - (Math.abs(meanLuma - 128) / 128) * 100, 0, 100);
  const sharpnessScore = clamp((sharpness / 90) * 100, 0, 100);
  const score = Math.round(sharpnessScore * 0.65 + exposureScore * 0.35);

  return {
    classification: rejected ? "REJECTED" : warnings.length ? "ACCEPTED_WITH_WARNING" : "ACCEPTED",
    score,
    warnings,
    fingerprint: buildFingerprint(pixels, width, height),
  };
}

function buildFingerprint(pixels, width, height) {
  const columns = 12;
  const rows = 9;
  const fingerprint = new Uint8Array(columns * rows);

  for (let cellY = 0; cellY < rows; cellY += 1) {
    for (let cellX = 0; cellX < columns; cellX += 1) {
      const startX = Math.floor((cellX * width) / columns);
      const endX = Math.max(startX + 1, Math.floor(((cellX + 1) * width) / columns));
      const startY = Math.floor((cellY * height) / rows);
      const endY = Math.max(startY + 1, Math.floor(((cellY + 1) * height) / rows));
      let sum = 0;
      let count = 0;

      for (let y = startY; y < Math.min(endY, height); y += 1) {
        for (let x = startX; x < Math.min(endX, width); x += 1) {
          sum += pixels[y * width + x];
          count += 1;
        }
      }

      fingerprint[cellY * columns + cellX] = Math.round(sum / count);
    }
  }

  return fingerprint;
}

function fingerprintDistance(left, right) {
  if (!left?.length || left.length !== right?.length) {
    return Number.POSITIVE_INFINITY;
  }

  let totalDifference = 0;
  for (let index = 0; index < left.length; index += 1) {
    totalDifference += Math.abs(left[index] - right[index]);
  }
  return totalDifference / left.length;
}

export function selectVisionFrames(frames, maxFrames = 3) {
  if (!Array.isArray(frames) || frames.length === 0 || !Number.isInteger(maxFrames) || maxFrames < 1) {
    return { selected: [], frameStatuses: [] };
  }

  const statuses = new Map(frames.map((frame) => [
    frame.id,
    frame.quality?.classification === "REJECTED" ? "REJECTED" : "NOT_SELECTED",
  ]));
  const candidates = frames
    .filter((frame) => frame.dataUrl)
    .sort((left, right) => (right.quality?.score || 0) - (left.quality?.score || 0)
      || right.capturedAt - left.capturedAt);
  const usableCandidates = candidates.filter((frame) => frame.quality?.classification !== "REJECTED");
  const selected = [];

  for (const candidate of usableCandidates) {
    const duplicate = selected.some(
      (chosen) => fingerprintDistance(candidate.quality?.fingerprint, chosen.quality?.fingerprint) < DUPLICATE_DISTANCE_THRESHOLD,
    );
    if (duplicate) {
      statuses.set(candidate.id, "DUPLICATE");
    } else if (selected.length < maxFrames) {
      statuses.set(candidate.id, candidate.quality?.classification || "ACCEPTED_WITH_WARNING");
      selected.push(candidate);
    }
  }

  if (selected.length === 0 && candidates.length > 0) {
    const fallback = candidates[0];
    statuses.set(fallback.id, "LOW_QUALITY");
    selected.push(fallback);
  }

  return {
    selected: selected.sort((left, right) => left.capturedAt - right.capturedAt),
    frameStatuses: frames.map((frame) => ({ id: frame.id, status: statuses.get(frame.id) })),
  };
}

export function selectFreshVisionFrames(frames, maxAgeMs = 45_000, now = Date.now()) {
  const freshFrames = Array.isArray(frames)
    ? frames.filter((frame) => now - frame.capturedAt < maxAgeMs)
    : [];
  return selectVisionFrames(freshFrames).selected;
}

export function shouldClearVisionFramesAfterSend(sendResult) {
  return sendResult !== false;
}
