"""
Run once while building the image: downloads every model the service needs (MeloTTS's English voice, the checkpoints,
and the data they read), so the running service never fetches anything. Synthesises one sentence and extracts its tone
colour to prove the whole path works.
"""
import os
import tempfile
from pathlib import Path

from huggingface_hub import hf_hub_download

# OpenVoice v2 checkpoints (MIT) from MyShell's Hugging Face repository, pinned to one commit; the zip on S3 that
# OpenVoice's docs named is gone. Only what the service uses: the converter and the English base speaker's tone.
REPO, REVISION = "myshell-ai/OpenVoiceV2", "f36e7edfe1684461a8343844af60babc2efbb727"
target = Path(os.environ.get("VOICE_CHECKPOINTS", "/models/checkpoints_v2"))
for name in ("converter/config.json", "converter/checkpoint.pth", "base_speakers/ses/en-newest.pth"):
    hf_hub_download(REPO, name, revision=REVISION, local_dir=target)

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
