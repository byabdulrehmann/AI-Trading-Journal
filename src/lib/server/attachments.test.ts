import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

// A temp database and attachment folder: never touches data/.
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-attach-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
/** The uploads folder of one storage area, as the disk store lays it out. */
const stored = (area: string) => {
  const d = path.join(dir, "storage", area);
  mkdirSync(d, { recursive: true });
  return d;
};

const { closeDb } = await import("./db");
const { createUser } = await import("./auth");
const J = await import("./repo/journal");
const A = await import("./attachments");
const { TradeInput } = await import("@/lib/domain/types");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const PDF = Buffer.from("%PDF-1.7\nhello");
const HTML = Buffer.from("<!doctype html><script>alert(1)</script>");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe("attachments", () => {
  let owner = 0;
  let stranger = 0;
  let tradeId = 0;

  before(async () => {
    owner = ((await createUser("owner@example.test", "correct horse battery", "")) as { id: number }).id;
    stranger = ((await createUser("stranger@example.test", "correct horse battery", "")) as { id: number }).id;
    const account = await J.createAccount(owner, { name: "Main", broker: "", currency: "USD", startingBalance: 0 });
    tradeId = (await J.createTrade(owner, TradeInput.parse({ accountId: account.id, symbol: "EURUSD", side: "long", openedAt: "2026-02-01T09:00:00.000Z", entryPrice: 1.1, quantity: 1000 }))).id;
  });

  after(async () => {
    await closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  const refused = (fn: () => Promise<unknown>, status: number) => assert.rejects(fn, (e: unknown) => e instanceof A.AttachmentError && e.status === status);

  test("stores an allowed file and serves it back with the sniffed type", async () => {
    const a = await A.saveAttachment(owner, tradeId, { kind: "chart", filename: "entry.png", bytes: PNG });
    assert.equal(a.mime, "image/png");
    const read = await A.readAttachment(owner, a.id);
    assert.deepEqual(read?.bytes, PNG);
    assert.equal(read?.mime, "image/png");
    assert.match(A.contentDisposition(read!.mime, read!.filename), /^inline; filename="entry.png"/);
  });

  test("the type comes from the bytes, not the name", async () => {
    const a = await A.saveAttachment(owner, tradeId, { kind: "document", filename: "looks-like.png", bytes: PDF });
    assert.equal(a.mime, "application/pdf");
    assert.match(A.contentDisposition(a.mime, a.filename), /^attachment;/);
  });

  test("refuses a renamed HTML file and SVG", async () => {
    await refused(() => A.saveAttachment(owner, tradeId, { kind: "chart", filename: "chart.png", bytes: HTML }), 415);
    await refused(() => A.saveAttachment(owner, tradeId, { kind: "chart", filename: "chart.svg", bytes: SVG }), 415);
  });

  test("refuses empty and oversized files", async () => {
    await refused(() => A.saveAttachment(owner, tradeId, { kind: "chart", filename: "a.png", bytes: Buffer.alloc(0) }), 422);
    await refused(() => A.saveAttachment(owner, tradeId, { kind: "chart", filename: "a.png", bytes: Buffer.concat([PNG, Buffer.alloc(A.MAX_ATTACHMENT_BYTES)]) }), 413);
  });

  test("path traversal in the filename is harmless", async () => {
    const existing = new Set(readdirSync(stored("attachments")));
    const a = await A.saveAttachment(owner, tradeId, { kind: "chart", filename: "..\\..\\../../etc/passwd\r\nX: y\".png", bytes: PNG });
    assert.equal(a.filename, "passwdX y.png");
    const added = readdirSync(stored("attachments")).filter((f) => !existing.has(f));
    assert.equal(added.length, 1);
    assert.match(added[0], /^[0-9a-f-]{36}\.png$/);
    assert.equal(existsSync(path.join(dir, "etc")), false);
  });

  test("another user can't add, read or delete", async () => {
    const a = await A.saveAttachment(owner, tradeId, { kind: "chart", filename: "mine.png", bytes: PNG });
    await refused(() => A.saveAttachment(stranger, tradeId, { kind: "chart", filename: "x.png", bytes: PNG }), 404);
    assert.equal(await A.readAttachment(stranger, a.id), null);
    assert.equal(await A.deleteAttachment(stranger, a.id), false);
    assert.ok(await A.readAttachment(owner, a.id));
  });

  test("delete removes the file and the row", async () => {
    const count = readdirSync(stored("attachments")).length;
    const a = await A.saveAttachment(owner, tradeId, { kind: "chart", filename: "gone.png", bytes: PNG });
    assert.equal(await A.deleteAttachment(owner, a.id), true);
    assert.equal(readdirSync(stored("attachments")).length, count);
    assert.equal(await A.readAttachment(owner, a.id), null);
    assert.equal((await J.getTrade(owner, tradeId))?.attachments?.some((x) => x.id === a.id), false);
  });

  test("stops at the per-trade limit", async () => {
    const fresh = (await J.createTrade(owner, TradeInput.parse({ accountId: (await J.listAccounts(owner))[0].id, symbol: "GBPUSD", side: "long", openedAt: "2026-02-02T09:00:00.000Z", entryPrice: 1.2, quantity: 1000 }))).id;
    for (let i = 0; i < A.MAX_ATTACHMENTS_PER_TRADE; i++) await A.saveAttachment(owner, fresh, { kind: "chart", filename: `${i}.png`, bytes: PNG });
    await refused(() => A.saveAttachment(owner, fresh, { kind: "chart", filename: "more.png", bytes: PNG }), 422);
  });

  test("a soft-deleted trade's attachment isn't served", async () => {
    const a = await A.saveAttachment(owner, tradeId, { kind: "chart", filename: "hidden.png", bytes: PNG });
    await J.setTradesDeleted(owner, [tradeId], true);
    assert.equal(await A.readAttachment(owner, a.id), null);
    await J.setTradesDeleted(owner, [tradeId], false);
    assert.ok(await A.readAttachment(owner, a.id));
  });
});
