import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, mock, test } from "node:test";

/**
 * The status checks and the scheduled alert, through the real routes. Real Postgres (PGlite, in memory); every
 * outside request fails, as when the market-data sites are down, so nothing leaves the test. Never touches data/.
 */
const dir = mkdtempSync(path.join(tmpdir(), "journal-status-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_OUTBOX_DIR = path.join(dir, "outbox");
process.env.ADMIN_EMAILS = "boss@example.test, second@example.test";
delete process.env.VOICE_SERVICE_URL;
delete process.env.MARKET_DATA_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.RESEND_API_KEY;
globalThis.fetch = async () => {
  throw new Error("offline");
};

const g = globalThis as unknown as { __cookie: string | undefined };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => ({ value: globalThis.__cookie }), set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    return next(spec, ctx);
  },
});

const { claim, closeDb, deleteSetting, putSetting, run } = await import("./db");
const A = await import("./auth");
const S = await import("./status");

type Handler = (req: Request) => Promise<Response>;
const route = async (p: string) => (await import(`@/app/api/${p}/route`)) as Partial<Record<"GET" | "POST", Handler>>;
const check = async () => {
  const r = await S.scheduledCheck();
  return { down: r.checks.some((c) => c.state === "down"), states: Object.fromEntries(r.checks.map((c) => [c.id, c.state])), alerted: r.alerted, recovered: r.recovered };
};
const outbox = () => {
  const d = process.env.APP_OUTBOX_DIR!;
  return existsSync(d) ? readdirSync(d).sort().map((f) => JSON.parse(readFileSync(path.join(d, f), "utf8")) as { to: string; subject: string; text: string }) : [];
};

let traderToken = "";
let bossToken = "";
before(async () => {
  const signIn = async (email: string) => {
    const u = (await A.createUser(email, "correct horse battery", "")) as { id: number };
    await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), u.id); // admins need a confirmed email
    const token = randomBytes(16).toString("hex");
    await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", createHash("sha256").update(token).digest("hex"), u.id, new Date().toISOString(), "2999-01-01", new Date().toISOString());
    return { id: u.id, token };
  };
  bossToken = (await signIn("boss@example.test")).token;
  traderToken = (await signIn("trader@example.test")).token;
});
after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("the admin status page", () => {
  test("is for administrators only, and shows every check", async () => {
    g.__cookie = traderToken;
    assert.equal((await (await route("admin/status")).GET!(new Request("http://localhost/api/admin/status"))).status, 403);
    g.__cookie = bossToken;
    const res = await (await route("admin/status")).GET!(new Request("http://localhost/api/admin/status"));
    const body = (await res.json()) as { checks: { id: string; state: string }[]; scheduled: boolean };
    assert.equal(res.status, 200);
    assert.deepEqual(body.checks.map((c) => c.id), ["database", "email", "voice", "ai", "ai-budget", "ai-models", "rag", "errors", "backup", "cot", "fred", "dbnomics", "ecb", "calendar"]);
    assert.equal(body.checks[0].state, "ok", "the database answers");
    assert.equal(body.checks.find((c) => c.id === "voice")?.state, "off", "no voice service set up");
    assert.equal(body.scheduled, false, "only production runs the scheduled check");
  });
});

describe("the scheduled check", () => {
  test("emails every administrator once when feeds break, then once when they recover", async () => {
    const first = await check();
    assert.ok(first.down, "a broken part");
    assert.equal(first.states.cot, "down", "the CFTC couldn't be reached");
    assert.ok(first.alerted.includes("cot"));
    const alerts = outbox();
    assert.deepEqual(alerts.map((m) => m.to).sort(), ["boss@example.test", "second@example.test"]);
    assert.match(alerts[0].subject, /Positioning \(CFTC\).*not working/);
    assert.match(alerts[0].text, /\/admin\/status/);
    assert.ok(await S.lastScheduledRun());

    const second = await check();
    assert.ok(second.down);
    assert.deepEqual(second.alerted, [], "still broken: not reported again");
    assert.equal(outbox().length, alerts.length, "no new emails");

    // The feeds come back: fresh data and no saved error. (Each feed waits an hour before trying again.)
    for (const k of ["cot", "dbnomics", "ecb"]) await deleteSetting(`${k}:error`);
    await run("INSERT INTO cot_reports (code, report_date, long, short, open_interest) VALUES ('099741', ?, 1, 1, 2)", new Date().toISOString().slice(0, 10));
    await run("INSERT INTO settings (key, value) VALUES ('dbnomics:fetched', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(Date.now()));
    await run("INSERT INTO price_bars (symbol, timeframe, time, open, high, low, close) VALUES ('ecb:USD', 'D1', ?, 1, 1, 1, 1)", Math.floor(Date.now() / 1000));
    const third = await check();
    assert.equal(third.down, false, third.states.cot);
    assert.deepEqual(third.recovered.sort(), first.alerted.sort());
    assert.match(outbox().at(-1)!.subject, /working again/);
  });
});

describe("the timer", () => {
  test("runs the check soon after boot, then every 15 minutes, one round at a time", async () => {
    await deleteSetting("status:last-run");
    await deleteSetting("claim:status-check");
    mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    try {
      S.startScheduledChecks();
      S.startScheduledChecks(); // a second start (hot reload) adds no second timer
      mock.timers.tick(60_000);
      for (let i = 0; i < 50 && !(await S.lastScheduledRun()); i++) await new Promise((r) => setImmediate(r));
      const first = await S.lastScheduledRun();
      assert.ok(first, "ran after a minute");
      // Another process's round within 14 minutes is turned away by the claim.
      assert.equal(await claim("status-check", S.CHECK_EVERY - 60_000), false);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("the backup check", () => {
  type Step = { name: string; conclusion: string };
  /** GitHub's Actions API with one completed backup run, as it answers it. */
  const github = (run: { conclusion: string; hoursAgo: number } | null, steps: Step[] = [{ name: "Dump", conclusion: "success" }]) => {
    const seen: string[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
      if (url.endsWith("/jobs")) return Response.json({ jobs: [{ steps }] });
      const runs = run ? [{ id: 7, conclusion: run.conclusion, updated_at: new Date(Date.now() - run.hoursAgo * 3_600_000).toISOString(), html_url: "https://github.com/o/r/actions/runs/7" }] : [];
      return Response.json({ workflow_runs: runs });
    }) as typeof fetch;
    return seen;
  };
  const backup = async () => (await S.runChecks()).find((c) => c.id === "backup")!;
  const realFetch = globalThis.fetch;

  test("is off until a GitHub token is set", async () => {
    assert.equal((await backup()).state, "off");
  });

  test("reads the last run's result, and whether it actually saved anything", async () => {
    process.env.GITHUB_STATUS_TOKEN = "github_pat_test";
    process.env.GITHUB_REPOSITORY = "owner/journal";
    try {
      const seen = github({ conclusion: "success", hoursAgo: 5 });
      const ok = await backup();
      assert.equal(ok.state, "ok", ok.detail);
      assert.ok(seen[0].startsWith("https://api.github.com/repos/owner/journal/actions/workflows/backup.yml/runs?status=completed"));
      assert.ok(seen.every((s) => s.endsWith("Bearer github_pat_test")));

      github({ conclusion: "success", hoursAgo: 5 }, [{ name: "Dump", conclusion: "skipped" }]);
      assert.match((await backup()).detail, /saved nothing/, "green but no dump: the secrets are missing");
      assert.equal((await backup()).state, "down");

      github({ conclusion: "failure", hoursAgo: 5 });
      assert.equal((await backup()).state, "down");

      github({ conclusion: "success", hoursAgo: 40 });
      assert.match((await backup()).detail, /No backup for 40 hours/);

      github(null);
      assert.equal((await backup()).state, "down");

      globalThis.fetch = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
      const refused = await backup();
      assert.equal(refused.state, "warn", "GitHub trouble isn't a failed backup");
      assert.match(refused.detail, /read access to Actions/);

      process.env.GITHUB_REPOSITORY = "owner/journal/../../x";
      assert.equal((await backup()).state, "warn");
    } finally {
      delete process.env.GITHUB_STATUS_TOKEN;
      delete process.env.GITHUB_REPOSITORY;
      globalThis.fetch = realFetch;
    }
  });

  test("with LOCAL_BACKUP_DIR it reports the local backups instead, and a failed or late one is down", async () => {
    process.env.LOCAL_BACKUP_DIR = path.join(dir, "backups");
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    try {
      assert.equal((await backup()).state, "off", "PGlite can't be dumped with pg_dump");
      process.env.DATABASE_URL = "postgres://journal@127.0.0.1:1/journal"; // only read by the check, never connected to
      assert.equal((await backup()).state, "warn", "none yet");
      await putSetting("backup:local:at", hoursAgo(3));
      await putSetting("backup:local:size", String(5 * 1_048_576));
      const ok = await backup();
      assert.equal(ok.state, "ok");
      assert.match(ok.detail, /5\.0 MB/);
      await putSetting("backup:local:at", hoursAgo(40));
      assert.match((await backup()).detail, /No local backup for 40 hours/);
      await putSetting("backup:local:error", "pg_dump: not found");
      const failed = await backup();
      assert.equal(failed.state, "down");
      assert.match(failed.detail, /pg_dump: not found/);
    } finally {
      delete process.env.LOCAL_BACKUP_DIR;
      delete process.env.DATABASE_URL;
      for (const k of ["at", "size", "error"]) await deleteSetting(`backup:local:${k}`);
    }
  });
});
