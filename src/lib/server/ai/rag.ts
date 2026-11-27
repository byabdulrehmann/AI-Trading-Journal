import "server-only";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Settings, Trade } from "@/lib/domain/types";
import { db, transaction } from "../db";
import { listTrades } from "../repo/journal";
import { listDays } from "../repo/daily";
import { listPlaybooks } from "../repo/playbooks";

/**
 * Retrieval for the AI Coach: finds the user's own records that fit a question, so the model answers
 * from them. Everything runs here: SQLite FTS5 for words and symbols, plus a small embedding model
 * (all-MiniLM-L6-v2, loaded offline from models/) for meaning. Without the model, words alone still work.
 */
export const RECORD_KINDS = ["trade", "trade_note", "journal", "note", "playbook"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordDoc {
  kind: RecordKind;
  /** Trade, note or playbook id, or the journal day. */
  ref: string;
  text: string;
}

export interface Hit extends RecordDoc {
  score: number;
}

const MAX_TEXT = 4000;
const POOL = 30;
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

/** Every record the user can search, built fresh from the journal. Sample data counts only while it's all there is. */
export function documents(userId: number): RecordDoc[] {
  const real = listTrades(userId);
  const sample = real.length === 0;
  const trades = sample ? listTrades(userId, { includeSample: true }) : real;
  const docs = trades.flatMap(tradeDocs);
  for (const d of listDays(userId, sample))
    if (d.plan.trim() || d.recap.trim()) docs.push({ kind: "journal", ref: d.date, text: `Daily journal ${d.date}. Plan: ${d.plan}\nRecap: ${d.recap}` });
  const notes = db()
    .prepare(`SELECT id, title, body FROM notes WHERE user_id = ? AND deleted_at IS NULL ${sample ? "" : "AND is_sample = 0"}`)
    .all(userId) as { id: number; title: string; body: string }[];
  for (const n of notes) if (n.title.trim() || n.body.trim()) docs.push({ kind: "note", ref: String(n.id), text: `${n.title}\n${n.body}` });
  for (const p of listPlaybooks(userId, sample))
    docs.push({ kind: "playbook", ref: String(p.id), text: `Playbook ${p.name}. ${p.description}\n${p.rules.map((r) => `${r.group}: ${r.text}`).join("\n")}` });
  return docs.map((d) => ({ ...d, text: d.text.slice(0, MAX_TEXT) }));
}

const STOP = new Set("a an and are as at be but by can did do does for from had has have how i in is it me my of on or so that the this to was were what when where which who why will with you your about any did".split(" "));

/** An FTS5 query of the question's words, any of which may match. Null when nothing is left to search for. */
export function ftsQuery(question: string): string | null {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].filter((w) => !STOP.has(w)).slice(0, 24);
  return words.length ? words.map((w) => `"${w}"`).join(" OR ") : null;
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
const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Uint8Array) => new Float32Array(b.slice().buffer);

/** Brings the user's index in line with their records: new and changed ones are (re)embedded, removed ones dropped. */
export async function syncIndex(userId: number): Promise<void> {
  const conn = db();
  const docs = documents(userId);
  const stored = new Map(
    (conn.prepare("SELECT kind, ref_id, hash, vec IS NOT NULL AS has_vec FROM rag_chunks WHERE user_id = ?").all(userId) as { kind: string; ref_id: string; hash: string; has_vec: number }[]).map(
      (r) => [`${r.kind}:${r.ref_id}`, r],
    ),
  );
  const wantVectors = (await loadEmbedder()) !== null;
  const changed = docs.filter((d) => {
    const s = stored.get(`${d.kind}:${d.ref}`);
    return !s || s.hash !== sha(d.text) || (wantVectors && !s.has_vec);
  });
  const vectors = changed.length ? await embed(changed.map((d) => d.text)) : null;
  const keep = new Set(docs.map((d) => `${d.kind}:${d.ref}`));
  transaction(conn, () => {
    const remove = conn.prepare("DELETE FROM rag_chunks WHERE user_id = ? AND kind = ? AND ref_id = ?");
    for (const [key, s] of stored) if (!keep.has(key)) remove.run(userId, s.kind, s.ref_id);
    const upsert = conn.prepare(
      `INSERT INTO rag_chunks (user_id, kind, ref_id, hash, text, vec) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, kind, ref_id) DO UPDATE SET hash = excluded.hash, text = excluded.text, vec = excluded.vec`,
    );
    changed.forEach((d, i) => upsert.run(userId, d.kind, d.ref, sha(d.text), d.text, vectors ? toBlob(vectors[i]) : null));
  });
}

/** The user's records that best fit the question, limited to what their sharing setting allows. */
export async function retrieve(userId: number, question: string, sharing: Settings["jarvis"]["sharing"], limit: number): Promise<Hit[]> {
  const kinds = kindsFor(sharing);
  if (!kinds.length || limit < 1) return [];
  await syncIndex(userId);
  const conn = db();
  const inKinds = `kind IN (${kinds.map(() => "?").join(", ")})`;

  const lists: number[][] = [];
  const match = ftsQuery(question);
  if (match)
    lists.push(
      (conn.prepare(`SELECT c.id FROM rag_fts JOIN rag_chunks c ON c.id = rag_fts.rowid WHERE rag_fts MATCH ? AND c.user_id = ? AND c.${inKinds} ORDER BY bm25(rag_fts) LIMIT ${POOL}`).all(match, userId, ...kinds) as { id: number }[]).map((r) => r.id),
    );
  const [q] = (await embed([question])) ?? [];
  if (q) {
    const rows = conn.prepare(`SELECT id, vec FROM rag_chunks WHERE user_id = ? AND ${inKinds} AND vec IS NOT NULL`).all(userId, ...kinds) as { id: number; vec: Uint8Array }[];
    const scored = rows.map((r) => {
      const v = fromBlob(r.vec);
      let dot = 0;
      for (let i = 0; i < v.length; i++) dot += v[i] * q[i];
      return { id: r.id, dot };
    });
    lists.push(scored.filter((s) => s.dot >= MIN_SIMILARITY).sort((a, b) => b.dot - a.dot).slice(0, POOL).map((s) => s.id));
  }

  const top = fuse(lists).slice(0, limit);
  const get = conn.prepare("SELECT kind, ref_id, text FROM rag_chunks WHERE id = ? AND user_id = ?");
  return top.flatMap(({ id, score }) => {
    const r = get.get(id, userId) as { kind: RecordKind; ref_id: string; text: string } | undefined;
    return r ? [{ kind: r.kind, ref: r.ref_id, text: r.text, score }] : [];
  });
}
