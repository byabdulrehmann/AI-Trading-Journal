/**
 * Accounts for strangers: administrators come from ADMIN_EMAILS, not a column; emails get confirmed; each account
 * remembers the browsers it signs in from, so a sign-in from a new one can be told to its holder; links in emails carry
 * one-time tokens.
 */
export default String.raw`
ALTER TABLE users DROP COLUMN is_owner;
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

-- A hash of each browser's user agent, so signing out and back in on the same browser isn't a "new sign-in".
CREATE TABLE known_browsers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_hash TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, agent_hash)
);

-- Only a hash is kept; the token itself lives in the email. A row is deleted when it is used, so each works once.
CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX email_tokens_user ON email_tokens (user_id, purpose);
`;
