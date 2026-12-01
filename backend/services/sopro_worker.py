"""Thin Sopro worker for chat TTS. One loaded model, one JSON job per line.

This file is the Voxis adapter process. It does not modify the Sopro package.
"""

from __future__ import annotations

import json
import sys
import time
import traceback


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def reference_seconds(path: str):
    try:
        import soundfile as sf

        info = sf.info(path)
        rate = float(info.samplerate or 0)
        if rate <= 0:
            return None
        return round(info.frames / rate, 3)
    except Exception:
        return None


def prepare(tts, cache: dict, reference: str, streaming: bool):
    key = (reference, bool(streaming))
    cached = cache.get(key)
    if cached is not None:
        return cached
    prepared = tts.prepare_reference(ref_audio_path=reference, stream=bool(streaming))
    cache[key] = prepared
    return prepared


def synthesize(tts, text: str, reference: str, mode: str, lang: str, output: str, cache: dict) -> dict:
    streaming = mode == "stream"
    prepared = prepare(tts, cache, reference, streaming)
    started = time.perf_counter()
    if streaming:
        import torch

        chunks = []
        for chunk in tts.stream(text, ref=prepared, lang=lang or None):
            chunks.append(chunk.detach().cpu().reshape(-1))
        if not chunks:
            raise RuntimeError("Sopro streaming returned no audio.")
        wav = torch.cat(chunks, dim=-1)
    else:
        wav = tts.synthesize(text, ref=prepared, lang=lang or None)
        wav = wav.detach().cpu().reshape(-1)
    tts.save_wav(output, wav)
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    rate = float(getattr(tts, "sample_rate", 24000) or 24000)
    return {
        "ok": True,
        "mode": "stream" if streaming else "offline",
        "elapsed_ms": elapsed_ms,
        "seconds": round(float(wav.shape[-1]) / rate, 3),
        "reference_seconds": reference_seconds(reference),
    }


def main() -> int:
    started = time.perf_counter()
    try:
        from sopro import SoproTTS

        model = __import__("os").environ.get("SOPRO_MODEL", "samuel-vitorino/sopro-v2-turbo")
        tts = SoproTTS.from_pretrained(model, device="cpu")
    except Exception as exc:
        emit({"ready": False, "error": f"{exc}"})
        return 1

    emit({
        "ready": True,
        "device": "cpu",
        "sample_rate": int(getattr(tts, "sample_rate", 24000) or 24000),
        "load_ms": int((time.perf_counter() - started) * 1000),
    })
    cache = {}
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            job = json.loads(raw)
            text = str(job.get("text") or "").strip()
            reference = str(job.get("reference") or "").strip()
            output = str(job.get("output") or "").strip()
            mode = "stream" if str(job.get("mode") or "").strip().lower() == "stream" else "offline"
            lang = str(job.get("lang") or "en").strip() or "en"
            if not text or not reference or not output:
                raise RuntimeError("Sopro job needs text, reference, and output.")
            emit(synthesize(tts, text, reference, mode, lang, output, cache))
        except Exception as exc:
            detail = " ".join(traceback.format_exception_only(type(exc), exc)).strip()
            emit({"ok": False, "error": detail or str(exc)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
