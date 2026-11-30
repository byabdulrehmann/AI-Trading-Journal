"""
Run once while building the image: downloads every model the service needs (MeloTTS's English voice, the checkpoints,
and the data they read), so the running service never fetches anything. Synthesises one sentence and extracts its tone
colour to prove the whole path works.
"""
import os
import tempfile
import urllib.request
import zipfile
from pathlib import Path

# OpenVoice v2 checkpoints, from the URL in OpenVoice's docs/USAGE.md (MIT).
CHECKPOINTS_URL = "https://myshell-public-repo-host.s3.amazonaws.com/openvoice/checkpoints_v2_0417.zip"
target = Path(os.environ.get("VOICE_CHECKPOINTS", "/models/checkpoints_v2"))

if not (target / "converter" / "checkpoint.pth").exists():
    with tempfile.TemporaryDirectory() as work:
        archive = Path(work) / "checkpoints.zip"
        urllib.request.urlretrieve(CHECKPOINTS_URL, archive)
        with zipfile.ZipFile(archive) as z:
            z.extractall(target.parent)

import torch  # noqa: E402
from melo.api import TTS  # noqa: E402
from openvoice.api import ToneColorConverter  # noqa: E402
from tone import tone_colour  # noqa: E402

converter = ToneColorConverter(str(target / "converter" / "config.json"), device="cpu")
converter.load_ckpt(str(target / "converter" / "checkpoint.pth"))
tts = TTS(language="EN_NEWEST", device="cpu")
speaker_id = next(iter(tts.hps.data.spk2id.values()))
with tempfile.TemporaryDirectory() as work:
    wav = Path(work) / "warmup.wav"
    tts.tts_to_file("Your journal is ready. This sentence checks that the voice works.", speaker_id, str(wav), speed=1.0, quiet=True)
    se = tone_colour(converter, str(wav), work)
    assert isinstance(se, torch.Tensor)
print("voice models ready")
