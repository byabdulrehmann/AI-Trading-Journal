import assert from "node:assert/strict";
import { test } from "node:test";
import { base32, hotp, matchStep, newSecret } from "./totp";

// RFC 6238 appendix B: the ASCII secret "12345678901234567890", SHA-1, 8 digits.
const RFC = base32(Buffer.from("12345678901234567890"));

test("codes match the RFC 6238 test vectors", () => {
  for (const [seconds, code] of [[59, "94287082"], [1111111109, "07081804"], [1234567890, "89005924"], [2000000000, "69279037"]] as const) {
    assert.equal(hotp(RFC, Math.floor(seconds / 30), 8), code);
  }
});

test("a code is accepted for its own step and one either side, and nothing else", () => {
  const secret = newSecret();
  const at = 1_700_000_000_000;
  const step = Math.floor(at / 30000);
  assert.equal(matchStep(secret, hotp(secret, step), at), step);
  assert.equal(matchStep(secret, hotp(secret, step - 1), at), step - 1);
  assert.equal(matchStep(secret, hotp(secret, step + 1), at), step + 1);
  assert.equal(matchStep(secret, hotp(secret, step - 2), at), null);
  assert.equal(matchStep(secret, hotp(secret, step + 2), at), null);
  assert.equal(matchStep(secret, "12345", at), null);
  assert.equal(matchStep(secret, "abcdef", at), null);
});

test("a fresh secret is 160 bits of base32", () => {
  assert.match(newSecret(), /^[A-Z2-7]{32}$/);
});
