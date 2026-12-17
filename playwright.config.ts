import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

// This file loads again in each worker, and the env var keeps it to one fresh folder per run: the database and uploads both live in it.
process.env.E2E_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), "jarvis-e2e-"));
// The build points next-env.d.ts at its own folder, so teardown puts this back.
process.env.E2E_NEXT_ENV ??= readFileSync("next-env.d.ts", "utf8");

const PORT = 3107;

export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/teardown.ts",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  // actionTimeout: a stuck click names its own line instead of using up the test's whole timeout.
  use: { baseURL: `http://localhost:${PORT}`, channel: "chrome", screenshot: "only-on-failure", trace: "retain-on-failure", actionTimeout: 20_000 },
  projects: [
    // Needs an empty database, so it runs before anything signs up.
    { name: "first-run", testMatch: /first-run\.spec\.ts/ },
    { name: "app", testIgnore: /first-run\.spec\.ts/, dependencies: ["first-run"] },
  ],
  webServer: {
    // A production build in its own folder: `next dev` allows one server per project, and another server may be reading .next.
    command: `npm run build && npx next start -H 127.0.0.1 -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      APP_DIST_DIR: ".next-e2e",
      // A production build, so it gets what production requires: a key, and its database and storage named on purpose.
      APP_PGLITE_DIR: path.join(process.env.E2E_DATA_DIR, "pglite"),
      // Empty, so a DATABASE_URL in .env.local can't point the tests at a real database (Next keeps a variable that is set).
      DATABASE_URL: "",
      LOCAL_BACKUP_DIR: "", // and no daily dumps from the throwaway database
      APP_STORAGE_DIR: path.join(process.env.E2E_DATA_DIR, "storage"),
      ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      // Account emails land as files here for the tests to read; links in them point at this server.
      APP_OUTBOX_DIR: path.join(process.env.E2E_DATA_DIR, "outbox"),
      SITE_URL: `http://localhost:${PORT}`,
      // OWNER_EMAIL in e2e/helpers.ts: the account first-run.spec.ts creates runs the site.
      ADMIN_EMAILS: "owner@example.test",
      // As production runs behind its proxy: rate limits count per visitor address (X-Forwarded-For), so signUp() in
      // e2e/helpers.ts can arrive from its own address instead of using up everyone's sign-up allowance.
      APP_TRUST_PROXY: "1",
      ANTHROPIC_API_KEY: "",
      // Made-up prices, so charts, replay and backtests run without a vendor. Never real data.
      APP_FAKE_MARKET_DATA: "1",
    },
  },
});
