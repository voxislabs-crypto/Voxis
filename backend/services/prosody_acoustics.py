#!/usr/bin/env python3
"""Dependency-light acoustic feature extraction for Voxis voice samples.

Input WAVs are mono PCM files produced by FFmpeg. Praat/Parselmouth is used
when installed; a bounded autocorrelation fallback keeps extraction usable
without third-party Python packages. Output is one JSON object on stdout.
"""
from __future__ import annotations

import json
import math
import statistics
import struct
import sys
import wave


def percentile(values, fraction):
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round((len(ordered) - 1) * fraction)))
    return float(ordered[index])


def energy_frames(samples, sample_rate, frame_ms=40, hop_ms=20):
    frame_size = max(1, int(sample_rate * frame_ms / 1000))
    hop_size = max(1, int(sample_rate * hop_ms / 1000))
    result = []
    for start in range(0, max(0, len(samples) - frame_size + 1), hop_size):
        frame = samples[start:start + frame_size]
        rms = math.sqrt(sum(value * value for value in frame) / len(frame))
        result.append(20.0 * math.log10(max(rms, 1e-7)))
    return result


def fallback_pitch(samples, sample_rate):
    frame_size = max(1, int(sample_rate * 0.04))
    hop_size = max(1, int(sample_rate * 0.02))
    min_lag = max(2, int(sample_rate / 400))
    max_lag = max(min_lag + 1, int(sample_rate / 55))
    values = []
    for start in range(0, max(0, len(samples) - frame_size + 1), hop_size):
        frame = samples[start:start + frame_size]
        mean = sum(frame) / len(frame)
        frame = [value - mean for value in frame]
        energy = sum(value * value for value in frame) / len(frame)
        if energy < 1e-5:
            continue
        best_lag = 0
        best_score = 0.0
        for lag in range(min_lag, min(max_lag, len(frame) // 2)):
            a = frame[:-lag]
            b = frame[lag:]
            denom = math.sqrt(sum(v * v for v in a) * sum(v * v for v in b)) or 1.0
            score = sum(x * y for x, y in zip(a, b)) / denom
            if score > best_score:
                best_score, best_lag = score, lag
        if best_lag and best_score >= 0.65:
            values.append(sample_rate / best_lag)
    return values


def analyze(path):
    with wave.open(path, "rb") as audio:
        channels = audio.getnchannels()
        width = audio.getsampwidth()
        sample_rate = audio.getframerate()
        frames = audio.getnframes()
        raw = audio.readframes(frames)

    if width != 2:
        raise ValueError("Acoustic worker expects 16-bit PCM WAV input")
    unpacked = struct.unpack("<" + "h" * (len(raw) // 2), raw)
    if channels > 1:
        mono = [sum(unpacked[i:i + channels]) / channels for i in range(0, len(unpacked), channels)]
    else:
        mono = list(unpacked)
    samples = [value / 32768.0 for value in mono]
    if sample_rate > 16000:
        factor = max(1, round(sample_rate / 16000))
        samples = [
            sum(samples[index:index + factor]) / len(samples[index:index + factor])
            for index in range(0, len(samples), factor)
        ]
        sample_rate = int(round(sample_rate / factor))
    duration = len(samples) / float(sample_rate or 1)

    energy = energy_frames(samples, sample_rate)
    pitch_values = []
    spectral_centroid = 0.0
    used_praat = False
    try:
        import numpy as np
        import parselmouth

        sound = parselmouth.Sound(np.asarray(samples, dtype=np.float64), sampling_frequency=sample_rate)
        pitch = sound.to_pitch(time_step=0.02, pitch_floor=55, pitch_ceiling=400)
        selected = pitch.selected_array
        pitch_values = [
            float(frequency)
            for frequency, strength in zip(selected["frequency"], selected["strength"])
            if float(frequency) > 0 and float(strength) >= 0.45
        ]
        spectrum = sound.to_spectrum()
        power = np.sum(np.square(spectrum.values), axis=0)
        frequencies = spectrum.x1 + np.arange(spectrum.nx) * spectrum.dx
        total = float(power.sum())
        if total > 0:
            spectral_centroid = float((frequencies * power).sum() / total)
        used_praat = True
    except Exception:
        pitch_values = fallback_pitch(samples, sample_rate)

    voiced_ratio = len(pitch_values) / max(1, len(energy))
    f0_median = statistics.median(pitch_values) if pitch_values else 0.0
    f0_p10 = percentile(pitch_values, 0.10)
    f0_p90 = percentile(pitch_values, 0.90)
    pitch_range = 12.0 * math.log2(f0_p90 / f0_p10) if f0_p10 > 0 and f0_p90 > 0 else 0.0

    contour = "unknown"
    if len(pitch_values) >= 6:
        third = max(1, len(pitch_values) // 3)
        first = statistics.median(pitch_values[:third])
        last = statistics.median(pitch_values[-third:])
        shift = 12.0 * math.log2(last / first) if first > 0 and last > 0 else 0.0
        if shift >= 1.5:
            contour = "rising"
        elif shift <= -1.5:
            contour = "falling"
        elif pitch_range >= 4.0:
            contour = "variable"
        else:
            contour = "level"

    energy_p10 = percentile(energy, 0.10)
    energy_p50 = percentile(energy, 0.50)
    energy_p90 = percentile(energy, 0.90)
    energy_range = max(0.0, energy_p90 - energy_p10)

    # Approximate syllabic nuclei from local energy peaks. This is an estimate,
    # not a transcript-derived word count.
    peak_threshold = percentile(energy, 0.60)
    peak_indices = []
    for index in range(1, len(energy) - 1):
        if energy[index] >= peak_threshold and energy[index] >= energy[index - 1] and energy[index] > energy[index + 1]:
            if not peak_indices or (index - peak_indices[-1]) * 0.02 >= 0.12:
                peak_indices.append(index)
    syllables_per_second = len(peak_indices) / duration if duration > 0 else 0.0

    confidence = min(1.0, max(0.0, 0.35 + voiced_ratio * 0.4 + min(pitch_range, 8.0) / 40.0))
    return {
        "available": True,
        "method": "praat" if used_praat else "autocorrelation",
        "sampleRate": sample_rate,
        "durationSeconds": round(duration, 3),
        "medianF0Hz": round(f0_median, 2),
        "minF0Hz": round(min(pitch_values), 2) if pitch_values else 0.0,
        "maxF0Hz": round(max(pitch_values), 2) if pitch_values else 0.0,
        "pitchRangeSemitones": round(pitch_range, 2),
        "pitchContour": contour,
        "voicedRatio": round(min(1.0, voiced_ratio), 3),
        "medianEnergyDb": round(energy_p50, 2),
        "energyRangeDb": round(energy_range, 2),
        "energyP10Db": round(energy_p10, 2),
        "energyP90Db": round(energy_p90, 2),
        "spectralCentroidHz": round(spectral_centroid, 2),
        "estimatedSyllablesPerSecond": round(syllables_per_second, 2),
        "confidence": round(confidence, 3),
    }


if __name__ == "__main__":
    try:
        print(json.dumps(analyze(sys.argv[1]), separators=(",", ":")))
    except Exception as exc:
        print(json.dumps({"available": False, "error": str(exc)}))
        sys.exit(1)
