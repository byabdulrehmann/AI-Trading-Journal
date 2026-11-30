"""
The coach's voice: MeloTTS reads a reply in a base English voice, and OpenVoice v2 gives it the tone colour of one
reference recording (both MIT). One process, one synthesis at a time: the models are CPU-heavy and not thread-safe.

Endpoints (all but /health need `Authorization: Bearer $VOICE_SERVICE_TOKEN`, which only the journal's server has):
  GET  /health                  ready, and on which device
  PUT  /references/{sha256}     the reference recording's bytes; its tone colour is extracted and cached by hash
  POST /speak                   {"text": ..., "reference": sha256} -> audio/wav, or 404 if that reference isn't cached

Nothing is logged about the text or the recording. Output carries OpenVoice's inaudible watermark.
"""
from __future__ import annotations

import os
import tempfile
import threading
from pathlib import Path

import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from core import MAX_REFERENCE_BYTES, authorized, clean_text, reference_matches, valid_sha

TOKEN = os.environ.get("VOICE_SERVICE_TOKEN", "")
CHECKPOINTS = Path(os.environ.get("VOICE_CHECKPOINTS", "/models/checkpoints_v2"))
CACHE = Path(os.environ.get("VOICE_CACHE", "/tmp/voice-cache"))
LANGUAGE = "EN_NEWEST"
WATERMARK = "@MyShell"

if not TOKEN:
    raise SystemExit("VOICE_SERVICE_TOKEN is not set.")

from melo.api import TTS  # noqa: E402  (heavy imports after the config check)
from openvoice import se_extractor  # noqa: E402
from openvoice.api import ToneColorConverter  # noqa: E402

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
CACHE.mkdir(parents=True, exist_ok=True)
converter = ToneColorConverter(str(CHECKPOINTS / "converter" / "config.json"), device=DEVICE)
converter.load_ckpt(str(CHECKPOINTS / "converter" / "checkpoint.pth"))
tts = TTS(language=LANGUAGE, device=DEVICE)
speaker_key, speaker_id = next(iter(tts.hps.data.spk2id.items()))
source_se = torch.load(CHECKPOINTS / "base_speakers" / "ses" / f"{speaker_key.lower().replace('_', '-')}.pth", map_location=DEVICE)
lock = threading.Lock()

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


def require(authorization: str | None) -> None:
    if not authorized(authorization, TOKEN):
        raise HTTPException(status_code=401, detail="Not allowed.")


def tone_path(sha: str) -> Path:
    return CACHE / f"{sha}.pth"


@app.get("/health")
def health():
    return {"ok": True, "device": DEVICE}


@app.put("/references/{sha}", status_code=204)
async def put_reference(sha: str, request: Request, authorization: str | None = Header(default=None)):
    require(authorization)
    if not valid_sha(sha):
        raise HTTPException(status_code=422, detail="Not a reference id.")
    if tone_path(sha).exists():
        return Response(status_code=204)
    body = await request.body()
    if len(body) > MAX_REFERENCE_BYTES or not reference_matches(sha, body):
        raise HTTPException(status_code=422, detail="The recording doesn't match its id, or is too large.")
    with tempfile.TemporaryDirectory() as work, lock:
        audio = Path(work) / f"{sha}.audio"
        audio.write_bytes(body)
        try:
            target_se, _ = se_extractor.get_se(str(audio), converter, target_dir=str(Path(work) / "processed"), vad=True)
        except Exception:
            raise HTTPException(status_code=422, detail="No clear speech was found in the recording.")
        torch.save(target_se, tone_path(sha))
    return Response(status_code=204)


@app.post("/speak")
async def speak(request: Request, authorization: str | None = Header(default=None)):
    require(authorization)
    try:
        data = await request.json()
    except Exception:
        raise HTTPException(status_code=422, detail="Send JSON.")
    text = clean_text(data.get("text")) if isinstance(data, dict) else None
    sha = data.get("reference") if isinstance(data, dict) else None
    if not text or not isinstance(sha, str) or not valid_sha(sha):
        raise HTTPException(status_code=422, detail="Send text and a reference id.")
    if not tone_path(sha).exists():
        return JSONResponse({"error": "unknown reference"}, status_code=404)
    target_se = torch.load(tone_path(sha), map_location=DEVICE)
    with tempfile.TemporaryDirectory() as work, lock:
        base, out = Path(work) / "base.wav", Path(work) / "out.wav"
        tts.tts_to_file(text, speaker_id, str(base), speed=1.0, quiet=True)
        converter.convert(audio_src_path=str(base), src_se=source_se, tgt_se=target_se, output_path=str(out), message=WATERMARK)
        audio = out.read_bytes()
    return Response(audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})
