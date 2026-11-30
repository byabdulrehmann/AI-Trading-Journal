"""The voice service's checks, kept apart from the models so they can be tested without them."""
from __future__ import annotations

import hashlib
import hmac
import re

MAX_TEXT = 1000
MAX_REFERENCE_BYTES = 20 * 1024 * 1024
_SHA = re.compile(r"^[0-9a-f]{64}$")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def authorized(header: str | None, token: str) -> bool:
    """Bearer token, compared in constant time. An empty configured token authorizes nothing."""
    if not token or not header:
        return False
    return hmac.compare_digest(header.encode(), f"Bearer {token}".encode())


def valid_sha(value: str) -> bool:
    return bool(_SHA.match(value))


def reference_matches(sha: str, body: bytes) -> bool:
    """The uploaded recording is exactly the one named, so a cached voice can't be swapped for another."""
    return valid_sha(sha) and 0 < len(body) <= MAX_REFERENCE_BYTES and hashlib.sha256(body).hexdigest() == sha


def clean_text(text: object) -> str | None:
    """What gets spoken: plain text, control characters out, whitespace folded, at most MAX_TEXT. None if empty or not text."""
    if not isinstance(text, str):
        return None
    cleaned = re.sub(r"\s+", " ", _CONTROL.sub(" ", text)).strip()
    return cleaned[:MAX_TEXT] if cleaned else None
