import type { Instrumentation } from "next";

/**
 * Every server error as one JSON line on stderr, for the host's log collector. Never the query string, headers,
 * cookies or body: those can carry tokens and personal data. The digest matches the one the user's error page shows.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  console.error(
    JSON.stringify({
      level: "error",
      time: new Date().toISOString(),
      method: request.method,
      path: request.path.split("?")[0],
      route: context.routePath,
      kind: context.routeType,
      error: err instanceof Error ? err.name : "unknown",
      message: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
      digest: typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : undefined,
    }),
  );
};

/** Checks production config and opens the database at startup. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Fail now, not on the first request that needs a secret.
  if (process.env.NODE_ENV === "production") {
    (await import("@/lib/server/crypto")).masterKey();
    (await import("@/lib/server/email")).checkEmailConfig();
    (await import("@/lib/server/market/provider")).checkMarketDataConfig();
    (await import("@/lib/server/voice")).checkVoiceConfig();
    if (!process.env.S3_BUCKET && !process.env.APP_STORAGE_DIR) throw new Error("S3_BUCKET is not set. Production stores uploads in a bucket.");
  }
  // Connects and applies migrations before the first request, so a bad DATABASE_URL stops the deploy and nobody waits on it.
  await (await import("@/lib/server/db")).one("SELECT 1");
}
