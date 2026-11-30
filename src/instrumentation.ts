/** Checks production config and opens the database at startup. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Fail now, not on the first request that needs a secret.
  if (process.env.NODE_ENV === "production") {
    (await import("@/lib/server/crypto")).masterKey();
    (await import("@/lib/server/email")).checkEmailConfig();
    (await import("@/lib/server/market/provider")).checkMarketDataConfig();
    (await import("@/lib/server/voice")).checkVoiceConfig();
  }
  // Connects and applies migrations before the first request, so a bad DATABASE_URL stops the deploy and nobody waits on it.
  await (await import("@/lib/server/db")).one("SELECT 1");
}
