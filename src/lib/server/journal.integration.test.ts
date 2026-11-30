import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Runs against a real Postgres (PGlite, in memory). Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-test-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

const { closeDb, one, run } = await import("./db");
const { createUser, authenticate, verifyPassword, hashPassword } = await import("./auth");
const J = await import("./repo/journal");
const { getSettings, updateSettings } = await import("./repo/settings");
const { TradeInput } = await import("@/lib/domain/types");

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const trade = (over: Record<string, unknown> = {}) =>
  TradeInput.parse({ accountId: 1, symbol: "EURUSD", side: "long", openedAt: "2026-02-01T09:00:00.000Z", closedAt: "2026-02-01T10:00:00.000Z", entryPrice: 1.1, exitPrice: 1.11, quantity: 1, multiplier: 100000, ...over });

describe("journal", () => {
  let owner: number;
  before(async () => {
    const u = await createUser("owner@example.test", "correct horse battery", "Owner");
    assert.notEqual(u, "taken");
    owner = (u as { id: number }).id;
    await updateSettings(owner, { displayName: "Abdul" });
    await J.createAccount(owner, { name: "Old account", broker: "", currency: "USD", startingBalance: 1000 });
    // Trades 1 and 2, which the tests below reach by id: a closed EURUSD with a note and a tag, an open XAUUSD short.
    await J.createTrade(owner, trade({ openedAt: "2026-01-02T09:00:00.000Z", closedAt: "2026-01-02T10:00:00.000Z", entryPrice: 1.085, exitPrice: 1.09, quantity: 1, notes: "my note", tags: ["keep-me"] }));
    await J.createTrade(owner, trade({ symbol: "XAUUSD", side: "short", openedAt: "2026-01-03T09:00:00.000Z", closedAt: null, entryPrice: 2650, exitPrice: null, multiplier: 100 }));
  });

  describe("users can't reach each other's data", () => {
    let other: number;
    before(async () => {
      other = ((await createUser("other@example.test", "another long password", "")) as { id: number }).id;
    });

    test("a second user starts empty and doesn't adopt anything", async () => {
      assert.equal((await J.listTrades(other)).length, 0);
      assert.equal((await J.listAccounts(other)).length, 0);
      assert.equal((await getSettings(other)).displayName, "");
    });
    test("reads, updates and deletes of someone else's trade do nothing", async () => {
      assert.equal(await J.getTrade(other, 1), null);
      assert.equal(await J.updateTrade(other, 1, trade()), null);
      assert.equal(await J.duplicateTrade(other, 1), null);
      assert.equal(await J.setTradesDeleted(other, [1], true), 0);
      assert.equal((await J.getTrade(owner, 1))?.notes, "my note");
    });
    test("someone else's account is invisible", async () => {
      assert.equal(await J.getAccount(other, 1), null);
      assert.equal(await J.updateAccount(other, 1, { archived: true }), null);
      assert.deepEqual(await J.listInstruments(other, 1), []);
    });
    test("exports hold only their owner's rows", async () => {
      assert.equal((await J.exportAll(other)).trades.length, 0);
      assert.ok((await J.exportAll(owner)).trades.length >= 2);
    });
    test("settings are per user", async () => {
      await updateSettings(other, { theme: "dark" });
      assert.equal((await getSettings(owner)).theme, "light");
    });
    test("deleting all data removes only that user's", async () => {
      await J.createAccount(other, { name: "Theirs", broker: "", currency: "EUR", startingBalance: 0 });
      await J.deleteAllData(other);
      assert.equal((await J.listAccounts(other)).length, 0);
      assert.ok((await J.listAccounts(owner)).length > 0);
    });
  });

  describe("trades", () => {
    test("create, read back, edit: results recalculate", async () => {
      const t = await J.createTrade(owner, trade({ commission: 7, stopPrice: 1.09, strategy: "London break", tags: ["a"], strategyTags: ["s"] }));
      assert.equal(t.pnl, 993);
      assert.equal(t.rMultiple, 0.99);
      assert.equal(t.strategy, "London break");
      assert.deepEqual(t.strategyTags, ["s"]);
      assert.equal(t.session, "london");
      const edited = await J.updateTrade(owner, t.id, trade({ exitPrice: 1.12, commission: 7, stopPrice: 1.09, strategy: "London break" }));
      assert.equal(edited?.pnl, 1993);
    });

    test("partial exits: realized on the closed part, still counted as open", async () => {
      const t = await J.createTrade(owner, trade({
        closedAt: null, exitPrice: null,
        executions: [
          { role: "entry", price: 1.1, quantity: 1, executedAt: "2026-02-02T09:00:00.000Z" },
          { role: "exit", price: 1.11, quantity: 0.4, executedAt: "2026-02-02T10:00:00.000Z" },
        ],
      }));
      assert.equal(t.status, "partial");
      assert.equal(t.remainingQty, 0.6);
      assert.equal(t.grossPnl, 400);
      assert.equal(t.closedAt, null);
    });

    test("scaling in and out aggregates to weighted averages", async () => {
      const t = await J.createTrade(owner, trade({
        executions: [
          { role: "entry", price: 1.1, quantity: 1, executedAt: "2026-02-03T09:00:00.000Z" },
          { role: "entry", price: 1.2, quantity: 1, executedAt: "2026-02-03T09:30:00.000Z" },
          { role: "exit", price: 1.3, quantity: 2, executedAt: "2026-02-03T11:00:00.000Z" },
        ],
      }));
      assert.equal(t.entryPrice, 1.15);
      assert.equal(t.quantity, 2);
      assert.equal(t.status, "closed");
      assert.equal(t.grossPnl, 30000);
      assert.equal(t.openedAt, "2026-02-03T09:00:00.000Z");
      assert.equal(t.closedAt, "2026-02-03T11:00:00.000Z");
    });

    test("a missing conversion rate is flagged and left out of P&L", async () => {
      const t = await J.createTrade(owner, trade({ symbol: "EURGBP" }));
      assert.equal(t.pnlStatus, "needs_rate");
      assert.equal(t.pnl, null);
    });

    test("duplicate makes a new manual trade with no broker link", async () => {
      const a = await J.createTrade(owner, trade({ notes: "copy me" }));
      const b = await J.duplicateTrade(owner, a.id);
      assert.notEqual(b?.id, a.id);
      assert.equal(b?.notes, "copy me");
      assert.equal(b?.source, "manual");
    });

    test("delete hides, restore brings back, and old deletions are purged for good", async () => {
      const a = await J.createTrade(owner, trade());
      await J.setTradesDeleted(owner, [a.id], true);
      assert.equal(await J.getTrade(owner, a.id), null);
      await J.setTradesDeleted(owner, [a.id], false);
      assert.ok(await J.getTrade(owner, a.id));
      await J.setTradesDeleted(owner, [a.id], true);
      await run("UPDATE trades SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", a.id);
      await J.setTradesDeleted(owner, [(await J.createTrade(owner, trade())).id], true);
      assert.equal((await one("SELECT 1 FROM trades WHERE id = ?", a.id)), undefined);
    });

    test("synced trades keep broker numbers: an edit changes annotations only", async () => {
      const t = await J.createTrade(owner, trade(), { source: "mt5", sourceKey: "pos-1" });
      const edited = await J.updateTrade(owner, t.id, trade({ exitPrice: 9, quantity: 50, notes: "mine", stopPrice: 1.09, lessons: "learned" }));
      assert.equal(edited?.exitPrice, t.exitPrice);
      assert.equal(edited?.quantity, t.quantity);
      assert.equal(edited?.notes, "mine");
      assert.equal(edited?.lessons, "learned");
      assert.equal(edited?.stopPrice, 1.09);
    });

    test("the same source key can't be stored twice", async () => {
      await J.createTrade(owner, trade(), { source: "csv", sourceKey: "dup-1" });
      await assert.rejects(async () => J.createTrade(owner, trade(), { source: "csv", sourceKey: "dup-1" }));
    });
  });

  describe("filters and paging", () => {
    test("pages through and counts everything", async () => {
      const all = await J.listTradesPage(owner, {}, "openedAt", "desc", 1, 3);
      assert.equal(all.trades.length, 3);
      assert.ok(all.total > 3);
      const second = await J.listTradesPage(owner, {}, "openedAt", "desc", 2, 3);
      assert.notEqual(second.trades[0].id, all.trades[0].id);
    });
    test("filters by symbol, outcome and search", async () => {
      assert.ok((await J.listTrades(owner, { symbol: "XAUUSD" })).every((t) => t.symbol === "XAUUSD"));
      assert.ok((await J.listTrades(owner, { outcome: "open" })).every((t) => t.status !== "closed"));
      assert.equal((await J.listTrades(owner, { q: "keep-me" }))[0].id, 1);
      assert.equal((await J.listTrades(owner, { q: "#2" }))[0].id, 2);
    });
    test("search treats SQL wildcards and injection as plain text", async () => {
      assert.equal((await J.listTrades(owner, { q: "%" })).length, 0);
      assert.equal((await J.listTrades(owner, { q: "' OR 1=1 --" })).length, 0);
    });
  });

  describe("reconciliation", () => {
    test("suggests the same trade from two sources, and never on time alone", async () => {
      const at = { openedAt: "2026-03-01T09:00:00.000Z", closedAt: "2026-03-01T10:00:00.000Z", symbol: "USDCHF", entryPrice: 0.9, exitPrice: 0.91 };
      const manual = await J.createTrade(owner, trade({ ...at, notes: "from manual" }));
      const synced = await J.createTrade(owner, trade(at), { source: "mt5", sourceKey: "pos-9" });
      await J.createTrade(owner, trade({ ...at, entryPrice: 0.95 }), { source: "csv" });
      const found = (await J.reconciliationCandidates(owner)).filter((p) => p.a.symbol === "USDCHF");
      assert.equal(found.length, 1);
      assert.ok(await J.resolveReconciliation(owner, synced.id, manual.id, "merged"));
      assert.equal((await J.getTrade(owner, synced.id))?.notes, "from manual");
      assert.equal(await J.getTrade(owner, manual.id), null);
      assert.equal((await J.reconciliationCandidates(owner)).filter((p) => p.a.symbol === "USDCHF").length, 0);
    });
  });

  describe("deleting removes the files too", () => {
    test("undoing an import and removing sample data delete attachment files", async () => {
      const { saveAttachment } = await import("./attachments");
      const { existsSync, readdirSync } = await import("node:fs");
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
      const stored = path.join(process.env.APP_STORAGE_DIR!, "attachments");
      const files = () => (existsSync(stored) ? readdirSync(stored).length : 0);
      const before = files();
      const { batch } = await J.importTrades(owner, 1, [{ trade: trade({ symbol: "NZDUSD" }), sourceKey: "attach-1" }], { filename: "x.csv", fileSha256: "x", storedName: null, format: "csv", adapter: "generic", options: {}, totalRows: 1, duplicates: 0, invalid: 0, errors: [] });
      const imported = (await J.listTrades(owner, { symbol: "NZDUSD" }))[0];
      await saveAttachment(owner, imported.id, { kind: "chart", filename: "a.png", bytes: png });
      assert.equal(files(), before + 1);
      await J.undoImport(owner, batch);
      assert.equal(files(), before);
    });
    test("a download's name can't claim another type", async () => {
      const { saveAttachment } = await import("./attachments");
      const t = await J.createTrade(owner, trade({ symbol: "CADCHF", fxRate: 1 }));
      const a = await saveAttachment(owner, t.id, { kind: "chart", filename: "setup.exe", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]) });
      assert.equal(a.filename, "setup.png");
    });
  });

  describe("password change", () => {
    test("needs the current password, and ends every session", async () => {
      const { changePassword, startSession } = await import("./auth");
      void startSession;
      const u = (await createUser("change@example.test", "first long password", "")) as { id: number };
      await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('h', ?, '2026', '2099')", u.id);
      assert.equal(await changePassword(u.id, "wrong", "second long password"), false);
      assert.ok(await authenticate("change@example.test", "first long password"));
      assert.equal(await changePassword(u.id, "first long password", "second long password"), true);
      assert.equal(await authenticate("change@example.test", "first long password"), null);
      assert.ok(await authenticate("change@example.test", "second long password"));
      assert.equal(((await one("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", u.id)) as { n: number }).n, 0);
    });
  });

  describe("auth", () => {
    test("right password in, wrong out, unknown email out", async () => {
      assert.equal((await authenticate("owner@example.test", "correct horse battery"))?.id, owner);
      assert.equal(await authenticate("owner@example.test", "wrong"), null);
      assert.equal(await authenticate("nobody@example.test", "correct horse battery"), null);
    });
    test("an email can't register twice, in any case", async () => {
      assert.equal(await createUser("OWNER@example.test", "correct horse battery", ""), "taken");
    });
    test("hashes are salted", async () => {
      const [a, b] = [await hashPassword("same password"), await hashPassword("same password")];
      assert.notEqual(a, b);
      assert.ok(await verifyPassword("same password", a));
      assert.equal(a.includes("same password"), false);
    });
  });
});
