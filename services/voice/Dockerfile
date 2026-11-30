# The coach's voice service. Build: docker build -t journal-voice services/voice
# Run:   docker run -p 8000:8000 -e VOICE_SERVICE_TOKEN=... -v voice-cache:/cache journal-voice
# CPU by default; a reply takes a few seconds per sentence on a modern CPU. Every model is fetched at build time.
FROM python:3.9-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg git build-essential \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# Every model cache under /models, so the unprivileged user that runs the service can read what the build fetched.
ENV HF_HOME=/models/hf TORCH_HOME=/models/torch NLTK_DATA=/models/nltk VOICE_CHECKPOINTS=/models/checkpoints_v2 VOICE_CACHE=/cache
# librosa's compiled helpers (numba) cache themselves beside their own files unless told otherwise, and the service's
# user can't write to site-packages.
ENV NUMBA_CACHE_DIR=/tmp/numba
COPY requirements.txt .
# CPU wheels from PyTorch's index; their own dependencies (and the build tools those need) from PyPI.
RUN pip install --no-cache-dir torch==2.2.2 torchaudio==2.2.2 --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple
RUN pip install --no-cache-dir --no-deps "git+https://github.com/myshell-ai/OpenVoice.git@74a1d147b17a8c3092dd5430504bd83ef6c7eb23" "git+https://github.com/myshell-ai/MeloTTS.git@209145371cff8fc3bd60d7be902ea69cbdb7965a" \
 && pip install --no-cache-dir -r requirements.txt \
 && python -m unidic download \
 && python -c "import nltk, os; [nltk.download(p, download_dir=os.environ['NLTK_DATA']) for p in ('averaged_perceptron_tagger', 'averaged_perceptron_tagger_eng', 'cmudict')]"

COPY core.py tone.py app.py warmup.py ./
RUN python warmup.py
# After warm-up nothing more is downloaded.
ENV HF_HUB_OFFLINE=1

# The warm-up ran as root and left numba's cache root's; the service's user needs to write it.
RUN useradd --system --uid 10001 tts && mkdir -p /cache /tmp/numba && chown -R tts /cache /tmp/numba && chmod -R a+rX /models
USER tts
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
