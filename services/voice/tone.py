"""The tone colour of a recording: OpenVoice's embedding, taken from the parts with speech only, since silence dilutes it.
Replaces OpenVoice's se_extractor, whose speech detection needs whisper-timestamped (GPLv3) and Whisper itself."""
from __future__ import annotations

from pathlib import Path

import librosa
import numpy as np
import soundfile

MIN_SPEECH_SECONDS = 2


def tone_colour(converter, audio: str, work: str):
    rate = converter.hps.data.sampling_rate
    y, _ = librosa.load(audio, sr=rate)
    parts = librosa.effects.split(y, top_db=30)
    speech = np.concatenate([y[a:b] for a, b in parts]) if len(parts) else y[:0]
    if len(speech) < rate * MIN_SPEECH_SECONDS:
        raise ValueError("too little speech")
    path = Path(work) / "speech.wav"
    soundfile.write(path, speech, rate)
    return converter.extract_se([str(path)])
