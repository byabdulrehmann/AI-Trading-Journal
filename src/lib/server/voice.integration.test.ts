import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

/** Real Postgres (PGlite, in memory), real storage on disk, and a stand-in for the voice service on a local port. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-voice-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.ADMIN_EMAILS = "admin@example.test";
const TOKEN = randomBytes(16).toString("hex");

const g = globalThis as unknown as { __cookie: string | undefined };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => ({ value: globalThis.__cookie }), set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    return next(spec, ctx);
  },
});

/** The voice service: knows references it has been sent, says 404 for others, answers /speak with fake WAV bytes. */
const fake = { up: true, known: new Set<string>(), seen: [] as { method: string; url: string; auth: string; body: Buffer }[] };
const service: Server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    fake.seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization ?? "", body });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end();
    const put = /^\/references\/([0-9a-f]{64})$/.exec(req.url!);
    if (req.method === "PUT" && put) {
      if (createHash("sha256").update(body).digest("hex") !== put[1]) return res.writeHead(422).end();
      fake.known.add(put[1]);
      return res.writeHead(204).end();
    }
    if (req.method === "POST" && req.url === "/speak") {
      const { reference } = JSON.parse(body.toString()) as { reference: string };
      if (!fake.known.has(reference)) return res.writeHead(404, { "content-type": "application/json" }).end('{"error":"unknown reference"}');
      return res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.from("RIFF0000WAVEspoken"));
    }
    res.writeHead(404).end();
  });
});

const { closeDb, run } = await import("./db");
const { createUser, currentUser } = await import("./auth");
const V = await import("./voice");
const routes = { reference: await import("@/app/api/voice/reference/route"), speak: await import("@/app/api/voice/speak/route") };

type U = import("./auth").User;
let admin: U;
let member: U;
let port = 0;
// 40 KB of "audio": a WAV header and silence. The service is a stand-in, so it never has to be real speech.
const wav = (fill: number) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.alloc(40 * 1024, fill)]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const stored = () => readdirSync(path.join(dir, "storage", "voice"));

async function signIn(id: number) {
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", sha(Buffer.from(token)), id, new Date().toISOString(), "2999-01-01", new Date().toISOString());
  g.__cookie = token;
}

before(async () => {
  await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
  port = (service.address() as { port: number }).port;
  admin = (await createUser("admin@example.test", "correct horse battery", "Admin")) as U;
  await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), admin.id); // admins need a confirmed email
  // Admin rights come with a session that passed two-step sign-in, not with the password alone.
  await signIn(admin.id);
  admin = (await currentUser())!;
  member = (await createUser("member@example.test", "correct horse battery", "Member")) as U;
});
after(async () => {
  service.close();
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  fake.seen.length = 0;
  process.env.VOICE_SERVICE_URL = `http://127.0.0.1:${port}`;
  process.env.VOICE_SERVICE_TOKEN = TOKEN;
});

describe("the recording", () => {
  test("audio is recognised by its bytes, never its name", () => {
    assert.equal(V.sniffAudio(wav(0)), "wav");
    assert.equal(V.sniffAudio(Buffer.from([0x49, 0x44, 0x33, 4])), "mp3");
    assert.equal(V.sniffAudio(Buffer.from("OggS\0\0")), "ogg");
    assert.equal(V.sniffAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), "webm");
    assert.equal(V.sniffAudio(Buffer.from("\0\0\0\x18ftypM4A ")), "m4a");
    assert.equal(V.sniffAudio(Buffer.from("<html><script>")), null);
  });

  test("too short or not audio is refused; a new recording replaces the old one and needs approving again", async () => {
    assert.equal((await V.saveReference(admin, Buffer.alloc(100))).ok, false);
    assert.equal((await V.saveReference(admin, Buffer.alloc(50 * 1024, 65))).ok, false);
    assert.deepEqual(await V.saveReference(admin, wav(1)), { ok: true });
    assert.ok(await V.setApproved(admin, true));
    assert.deepEqual(await V.saveReference(admin, wav(2)), { ok: true });
    assert.deepEqual(stored(), [`reference-${sha(wav(2))}.wav`]);
    assert.equal((await V.voiceStatus(admin)).admin?.approvedAt, null);
  });
});

describe("who hears it", () => {
  test("no service means nobody, whatever is saved", async () => {
    delete process.env.VOICE_SERVICE_URL;
    assert.deepEqual([(await V.voiceStatus(admin)).available, (await V.voiceStatus(member)).available], [false, false]);
    assert.equal((await V.speak(admin, "Hello")).ok, false);
    assert.equal(fake.seen.length, 0);
  });

  test("before approval only administrators; after it everyone; and members never see the setup", async () => {
    await V.setApproved(admin, false);
    assert.deepEqual([(await V.voiceStatus(admin)).available, (await V.voiceStatus(member)).available], [true, false]);
    assert.equal((await V.speak(member, "Hello")).ok, false);
    await V.setApproved(admin, true);
    assert.equal((await V.voiceStatus(member)).available, true);
    assert.equal((await V.voiceStatus(member)).admin, null);
  });
});

describe("speaking", () => {
  test("a service that forgot the recording gets it once, exactly, with the token, and then speaks", async () => {
    fake.known.clear();
    const r = await V.speak(member, "Your win rate is 52%.");
    assert.ok(r.ok);
    assert.equal(Buffer.from(await r.audio.arrayBuffer()).toString(), "RIFF0000WAVEspoken");
    assert.deepEqual(fake.seen.map((s) => [s.method, s.url.replace(/[0-9a-f]{64}/, "SHA")]), [["POST", "/speak"], ["PUT", "/references/SHA"], ["POST", "/speak"]]);
    assert.ok(fake.seen.every((s) => s.auth === `Bearer ${TOKEN}`));
    assert.deepEqual(fake.seen[1].body, wav(2));
    assert.deepEqual(JSON.parse(fake.seen[0].body.toString()), { text: "Your win rate is 52%.", reference: sha(wav(2)) });
  });

  test("a service that's down is a plain refusal, not a crash", async () => {
    process.env.VOICE_SERVICE_URL = "http://127.0.0.1:1";
    const r = await V.speak(member, "Hello");
    assert.equal(r.ok, false);
  });
});

describe("routes", () => {
  const upload = (consent: string) => {
    const form = new FormData();
    form.append("file", new Blob([wav(3)], { type: "audio/wav" }), "me.wav");
    form.append("consent", consent);
    return routes.reference.PUT(new Request("http://localhost/api/voice/reference", { method: "PUT", body: form }));
  };

  test("only an administrator uploads, and only with consent stated", async () => {
    g.__cookie = undefined;
    assert.equal((await upload("yes")).status, 401);
    await signIn(member.id);
    assert.equal((await upload("yes")).status, 403);
    await signIn(admin.id);
    assert.equal((await upload("no")).status, 422);
    assert.equal((await upload("yes")).status, 200);
  });

  test("speak needs a session, and passes the audio on as synthetic", async () => {
    g.__cookie = undefined;
    const ask = () => routes.speak.POST(new Request("http://localhost/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hi" }) }));
    assert.equal((await ask()).status, 401);
    await signIn(admin.id);
    const res = await ask();
    assert.equal(res.status, 200);
    assert.deepEqual([res.headers.get("content-type"), res.headers.get("x-voice")], ["audio/wav", "synthetic"]);
  });
});
