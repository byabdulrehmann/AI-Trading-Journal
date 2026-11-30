"""python -m unittest services/voice/test_core.py (no models needed)."""
import hashlib
import unittest

from core import MAX_TEXT, authorized, clean_text, reference_matches, valid_sha


class CoreTest(unittest.TestCase):
    def test_token(self):
        self.assertTrue(authorized("Bearer s3cret", "s3cret"))
        self.assertFalse(authorized("Bearer wrong", "s3cret"))
        self.assertFalse(authorized(None, "s3cret"))
        self.assertFalse(authorized("Bearer ", ""), "an unset token opens nothing")

    def test_reference_must_be_the_named_recording(self):
        body = b"RIFF....WAVEfmt "
        sha = hashlib.sha256(body).hexdigest()
        self.assertTrue(reference_matches(sha, body))
        self.assertFalse(reference_matches(sha, body + b"x"))
        self.assertFalse(reference_matches("../../etc/passwd", body))
        self.assertFalse(reference_matches(sha, b""))
        self.assertFalse(valid_sha(sha.upper()))

    def test_text(self):
        self.assertEqual(clean_text("  Your win rate\x00 is\n\n 52%. "), "Your win rate is 52%.")
        self.assertIsNone(clean_text("   "))
        self.assertIsNone(clean_text(42))
        self.assertEqual(len(clean_text("a" * 5000)), MAX_TEXT)


if __name__ == "__main__":
    unittest.main()
