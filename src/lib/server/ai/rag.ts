import "server-only";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Settings, Trade } from "@/lib/domain/types";
import { all, run, tx } from "../db";
import { listTrades } from "../repo/journal";
import { listDays } from "../repo/daily";
import { listPlaybooks } from "../repo/playbooks";

/**
 * Retrieval for the AI Coach: finds what fits a question, so the model answers from it instead of from memory.
 * Two corpora: the user's own records (private to them, filtered by their sharing setting) and the shared help and
 * guide pages in content/ (the same for everyone, no personal data). Each record or page is split into chunks,
 * embedded on this server by a small model (all-MiniLM-L6-v2, loaded offline from models/) and stored in Postgres
 * with pgvector (an HNSW index). A question is searched two ways, by words (Postgres full-text search) and by meaning
 * (vector distance), and the two rankings are fused. Without the model, words alone still work.
 *
 * Kept up to date by content hash: only new or changed chunks are embedded, removed ones are dropped. The user's
 * records are checked on every question (so an answer never misses today's note), and once a day the scheduled job
 * (reindexAll) re-reads the help and guide pages and pre-embeds every account, so questions rarely wait for it.
 */
export const RECORD_KINDS = ["trade", "trade_note", "journal", "note", "playbook"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordDoc {
  kind: RecordKind;
  /** Trade, note or playbook id, or the journal day. */
  ref: string;
  text: string;
}

/** The shared pages: help on using the app, and the owner's own trading guides. Not subject to sharing settings. */
export const SHARED_KINDS = ["help", "kb"] as const;
export type SharedKind = (typeof SHARED_KINDS)[number];

export interface Hit extends Omit<RecordDoc, "kind"> {
  kind: RecordKind | SharedKind;
  score: number;
}

const MAX_TEXT = 4000;
const POOL = 30;
// all-MiniLM-L6-v2 reads 256 word pieces at most, about 900 characters of English: longer chunks would be cut.
const CHUNK = 900;
const OVERLAP = 150;
// Below this cosine similarity, MiniLM matches are mostly noise.
const MIN_SIMILARITY = 0.2;

/** What the privacy setting lets reach a provider: written text only with "trades with notes". */
export function kindsFor(sharing: Settings["jarvis"]["sharing"]): RecordKind[] {
  if (sharing === "metrics") return [];
  if (sharing === "trades") return ["trade"];
  return [...RECORD_KINDS];
}

function tradeDocs(t: Trade): RecordDoc[] {
  const outcome = t.pnl === null ? "open" : t.pnl > 0 ? "win" : t.pnl < 0 ? "loss" : "breakeven";
  const facts = [
    `${t.side} ${t.symbol} ${t.openedAt.slice(0, 10)} ${outcome}`,
    t.strategy && `strategy ${t.strategy}`,
    t.setup && `setup ${t.setup}`,
    t.tags.length && `tags ${t.tags.join(", ")}`,
    t.mistakes.length && `mistakes ${t.mistakes.join(", ").replaceAll("_", " ")}`,
    t.emotionBefore && `felt ${t.emotionBefore} before`,
    t.emotionAfter && `felt ${t.emotionAfter} after`,
    t.followedPlan !== null && (t.followedPlan ? "followed plan" : "broke plan"),
    t.grade && `grade ${t.grade}`,
  ];
  const docs: RecordDoc[] = [{ kind: "trade", ref: String(t.id), text: facts.filter(Boolean).join(". ") }];
  const written = [t.planNotes, t.notes].filter((s) => s.trim()).join("\n");
  if (written) docs.push({ kind: "trade_note", ref: String(t.id), text: `${t.symbol} ${t.openedAt.slice(0, 10)}: ${written}` });
  return docs;
}

/** Every record the user can search, built fresh from the journal. */
export async function documents(userId: number): Promise<RecordDoc[]> {
  const docs = (await listTrades(userId)).flatMap(tradeDocs);
  for (const d of await listDays(userId))
    if (d.plan.trim() || d.recap.trim()) docs.push({ kind: "journal", ref: d.date, text: `Daily journal ${d.date}. Plan: ${d.plan}\nRecap: ${d.recap}` });
  const notes = (await all("SELECT id, title, body FROM notes WHERE user_id = ? AND deleted_at IS NULL", userId)) as { id: number; title: string; body: string }[];
  for (const n of notes) if (n.title.trim() || n.body.trim()) docs.push({ kind: "note", ref: String(n.id), text: `${n.title}\n${n.body}` });
  for (const p of await listPlaybooks(userId))
    docs.push({ kind: "playbook", ref: String(p.id), text: `Playbook ${p.name}. ${p.description}\n${p.rules.map((r) => `${r.group}: ${r.text}`).join("\n")}` });
  return docs.map((d) => ({ ...d, text: d.text.slice(0, MAX_TEXT) }));
}

const STOP = new Set("a an and are as at be but by can did do does for from had has have how i in is it me my of on or so that the this to was were what when where which who why will with you your about any did".split(" "));

/** A Postgres tsquery of the question's words, any of which may match. Null when nothing is left to search for. */
export function ftsQuery(question: string): string | null {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].filter((w) => !STOP.has(w)).slice(0, 24);
  return words.length ? words.join(" | ") : null;
}

/** Reciprocal rank fusion: merges ranked lists, rewarding items high in any of them. */
export function fuse(lists: number[][], k = 60): { id: number; score: number }[] {
  const scores = new Map<number, number>();
  for (const list of lists) list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}

const MODEL = "Xenova/all-MiniLM-L6-v2";
const MODEL_ROOT = path.join(/*turbopackIgnore: true*/ process.cwd(), "models");
type Embedder = (texts: string[], opts: object) => Promise<{ tolist(): number[][] }>;
let embedder: Promise<Embedder | null> | undefined;

function loadEmbedder(): Promise<Embedder | null> {
  embedder ??= (async () => {
    if (!existsSync(path.join(MODEL_ROOT, MODEL, "onnx", "model_quantized.onnx"))) {
      console.warn("[jarvis] No local embedding model (run `npm run models`), so the coach searches by words only.");
      return null;
    }
    try {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowRemoteModels = false;
      env.localModelPath = `${MODEL_ROOT}${path.sep}`;
      return (await pipeline("feature-extraction", MODEL, { dtype: "q8" })) as unknown as Embedder;
    } catch (err) {
      console.warn("[jarvis] Couldn't load the embedding model, so the coach searches by words only.", err);
      return null;
    }
  })();
  return embedder;
}

/** Normalised vectors, so a dot product is the cosine similarity. Null without the model. */
async function embed(texts: string[]): Promise<Float32Array[] | null> {
  const model = await loadEmbedder();
  if (!model) return null;
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const batch = await model(texts.slice(i, i + 32), { pooling: "mean", normalize: true });
    out.push(...batch.tolist().map((v) => Float32Array.from(v)));
  }
  return out;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const asVector = (v: Float32Array | number[]) => `[${Array.from(v).join(",")}]`;

/**
 * Splits a text into chunks of at most CHUNK characters at paragraph, then sentence, then word boundaries, each
 * starting with the text's first line (its title) and repeating the end of the one before, so a chunk read alone
 * still says what it belongs to.
 */
export function chunk(text: string, size = CHUNK, overlap = OVERLAP): string[] {
  if (text.length <= size) return [text];
  const nl = text.indexOf("\n");
  const title = nl > 0 && nl < 120 ? text.slice(0, nl) : "";
  const rest = title ? text.slice(nl + 1) : text;
  const room = size - (title ? title.length + 1 : 0);
  const pieces = rest.split(/\n\s*\n/).flatMap((p) => (p.length <= room ? [p] : p.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) ?? [p])).flatMap((p) => (p.length <= room ? [p] : p.match(new RegExp(`.{1,${room}}(\\s|$)`, "gs")) ?? [p]));
  const out: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && cur.length + p.length + 1 > room) {
      out.push(cur.trim());
      const tail = cur.slice(-overlap);
      cur = tail.slice(Math.max(0, tail.indexOf(" ") + 1));
    }
    cur += (cur ? "\n" : "") + p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((c) => (title ? `${title}\n${c}` : c).slice(0, size));
}

interface Row {
  kind: string;
  ref: string;
  chunkNo: number;
  text: string;
}

/** Brings one corpus's rows in line with `docs`: new and changed chunks are (re)embedded, removed ones dropped. */
async function sync(userId: number | null, docs: { kind: string; ref: string; text: string }[], kinds: readonly string[]): Promise<number> {
  const rows: Row[] = docs.flatMap((d) => chunk(d.text).map((text, chunkNo) => ({ kind: d.kind, ref: d.ref, chunkNo, text })));
  const owner = userId === null ? "user_id IS NULL" : "user_id = ?";
  const ownerArgs = userId === null ? [] : [userId];
  const stored = new Map(
    (await all<{ kind: string; ref_id: string; chunk_no: number; hash: string; has_vec: boolean }>(
      `SELECT kind, ref_id, chunk_no, hash, embedding IS NOT NULL AS has_vec FROM rag_chunks WHERE ${owner} AND kind IN (${kinds.map(() => "?").join(", ")})`,
      ...ownerArgs, ...kinds,
    )).map((r) => [`${r.kind}:${r.ref_id}:${r.chunk_no}`, r]),
  );
  const wantVectors = (await loadEmbedder()) !== null;
  const changed = rows.filter((r) => {
    const s = stored.get(`${r.kind}:${r.ref}:${r.chunkNo}`);
    return !s || s.hash !== sha(r.text) || (wantVectors && !s.has_vec);
  });
  const vectors = changed.length ? await embed(changed.map((r) => r.text)) : null;
  const keep = new Set(rows.map((r) => `${r.kind}:${r.ref}:${r.chunkNo}`));
  await tx(async () => {
    for (const [k, s] of stored)
      if (!keep.has(k)) await run(`DELETE FROM rag_chunks WHERE ${owner} AND kind = ? AND ref_id = ? AND chunk_no = ?`, ...ownerArgs, s.kind, s.ref_id, s.chunk_no);
    const upsert = `INSERT INTO rag_chunks (user_id, kind, ref_id, chunk_no, hash, text, embedding) VALUES (?, ?, ?, ?, ?, ?, ?::vector)
       ON CONFLICT ON CONSTRAINT rag_chunks_doc DO UPDATE SET hash = excluded.hash, text = excluded.text, embedding = excluded.embedding`;
    for (const [i, r] of changed.entries()) await run(upsert, userId, r.kind, r.ref, r.chunkNo, sha(r.text), r.text, vectors ? asVector(vectors[i]) : null);
  });
  return changed.length;
}

/** Brings the user's index in line with their records. */
export const syncIndex = (userId: number) => documents(userId).then((docs) => sync(userId, docs, RECORD_KINDS));

const CONTENT_ROOT = path.join(/*turbopackIgnore: true*/ process.cwd(), "content");

/** The help and guide pages, one document per `## ` section, titled with the page and section. */
export function sharedDocuments(root = CONTENT_ROOT): { kind: SharedKind; ref: string; text: string }[] {
  const out: { kind: SharedKind; ref: string; text: string }[] = [];
  for (const kind of SHARED_KINDS) {
    const dir = path.join(root, kind);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
      const md = readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n");
      const page = /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? file.replace(/\.md$/, "");
      for (const section of md.split(/^(?=##\s)/m)) {
        const heading = /^##\s+(.+)$/m.exec(section)?.[1]?.trim();
        const body = section.replace(/^#{1,2}\s+.+$/gm, "").trim();
        if (!body) continue;
        out.push({ kind, ref: `${file.replace(/\.md$/, "")}#${heading ?? "intro"}`, text: `${page}${heading ? `: ${heading}` : ""}\n${body}` });
      }
    }
  }
  return out;
}

let sharedSynced: Promise<number> | undefined;
/** Indexes the shared pages once per process (and again each day from reindexAll). */
export function syncShared(force = false): Promise<number> {
  if (force || !sharedSynced) sharedSynced = sync(null, sharedDocuments(), SHARED_KINDS).catch((err) => {
    sharedSynced = undefined;
    throw err;
  });
  return sharedSynced;
}

/**
 * The daily job: re-reads the help and guide pages and brings every account's index up to date, within a time
 * budget. What it doesn't reach is done the next day, or at the account's next question.
 */
export async function reindexAll(budgetMs = 10 * 60_000): Promise<{ shared: number; users: number; chunks: number }> {
  const until = Date.now() + budgetMs;
  const shared = await syncShared(true);
  let users = 0;
  let chunks = shared;
  for (const { id } of await all<{ id: number }>("SELECT id FROM users WHERE suspended_at IS NULL ORDER BY id")) {
    if (Date.now() > until) break;
    chunks += await syncIndex(id);
    users++;
  }
  return { shared, users, chunks };
}

/** The question's vector, made once and shared by retrieval and the answer cache. Null without the model. */
export async function embedQuery(question: string): Promise<Float32Array | null> {
  return (await embed([question]))?.[0] ?? null;
}

/**
 * What best fits the question: the user's records their sharing setting allows, and the shared pages.
 * `vector` is the question's, when the caller already has it.
 */
export async function retrieve(userId: number, question: string, sharing: Settings["jarvis"]["sharing"], limit: number, vector?: Float32Array | null): Promise<Hit[]> {
  if (limit < 1) return [];
  const kinds = kindsFor(sharing);
  if (kinds.length) await syncIndex(userId);
  await syncShared().catch((err) => console.error("[jarvis] help pages not indexed", err));
  const shared = SHARED_KINDS.map((k) => `'${k}'`).join(", ");
  const scope = kinds.length
    ? `((user_id = ? AND kind IN (${kinds.map(() => "?").join(", ")})) OR (user_id IS NULL AND kind IN (${shared})))`
    : `(user_id IS NULL AND kind IN (${shared}))`;
  const scopeArgs = kinds.length ? [userId, ...kinds] : [];

  const lists: number[][] = [];
  const match = ftsQuery(question);
  if (match)
    lists.push(
      (await all<{ id: number }>(`SELECT id FROM rag_chunks WHERE tsv @@ to_tsquery('english', ?) AND ${scope} ORDER BY ts_rank(tsv, to_tsquery('english', ?)) DESC LIMIT ${POOL}`, match, ...scopeArgs, match)).map((r) => r.id),
    );
  const q = vector === undefined ? await embedQuery(question) : vector;
  if (q) {
    const v = asVector(q);
    // Filtered HNSW search: keep scanning the index until enough rows pass the filter, instead of returning fewer.
    const rows = await tx(async () => {
      await run("SET LOCAL hnsw.iterative_scan = relaxed_order");
      return all<{ id: number; distance: number }>(`SELECT id, embedding <=> ?::vector AS distance FROM rag_chunks WHERE ${scope} AND embedding IS NOT NULL ORDER BY embedding <=> ?::vector LIMIT ${POOL}`, v, ...scopeArgs, v);
    });
    lists.push(rows.filter((r) => 1 - r.distance >= MIN_SIMILARITY).map((r) => r.id));
  }

  const top = fuse(lists).slice(0, limit);
  if (!top.length) return [];
  const found = await all<{ id: number; kind: Hit["kind"]; ref_id: string; text: string }>(
    `SELECT id, kind, ref_id, text FROM rag_chunks WHERE id IN (${top.map(() => "?").join(", ")}) AND ${scope}`,
    ...top.map((t) => t.id), ...scopeArgs,
  );
  return top.flatMap(({ id, score }) => {
    const r = found.find((f) => f.id === id);
    return r ? [{ kind: r.kind, ref: r.ref_id, text: r.text, score }] : [];
  });
}
