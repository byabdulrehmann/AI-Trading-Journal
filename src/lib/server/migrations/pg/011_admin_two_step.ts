/**
 * Two-step sign-in for administrators: an authenticator-app secret (encrypted with ENCRYPTION_KEY), the last code step
 * used (so a code can't be replayed), one-time backup codes (hashed), and when this session last passed the check.
 */
export default String.raw`
ALTER TABLE users ADD COLUMN totp_cipher TEXT;
ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
ALTER TABLE users ADD COLUMN totp_last_step BIGINT;
ALTER TABLE users ADD COLUMN totp_backup TEXT;
ALTER TABLE sessions ADD COLUMN two_step_at TEXT;
`;
