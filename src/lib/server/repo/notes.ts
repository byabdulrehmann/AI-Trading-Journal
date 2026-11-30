import "server-only";
import { all, insert, now, one, run, tx } from "../db";
import { audit } from "./audit";
import { VERSIONS_KEPT, previewOf, shouldSnapshot, type Note, type NoteInput, type NoteLink, type NoteLinkInput, type NoteSummary, type NoteVersion } from "@/lib/domain/notes";

type Row = { id: number; title: string; body: string; folder_id: number | null; tags: string; created_at: string; updated_at: string };

const toSummary = (r: Row): NoteSummary => ({ id: r.id, title: r.title, preview: previewOf(r.body), folderId: r.folder_id, tags: JSON.parse(r.tags), updatedAt: r.updated_at });

export interface NoteFilters {
  folderId?: number | "none";
  tag?: string;
  q?: string;
  tradeId?: number;
  day?: string;
}

export async function listNotes(userId: number, f: NoteFilters = {}): Promise<NoteSummary[]> {
  const where = ["n.user_id = ?", "n.deleted_at IS NULL"];
  const args: (string | number)[] = [userId];
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql);
    args.push(...values);
  };
  if (f.folderId === "none") add("n.folder_id IS NULL");
  else if (f.folderId) add("n.folder_id = ?", f.folderId);
  if (f.tag) add("EXISTS (SELECT 1 FROM json_array_elements_text(n.tags::json) AS e(value) WHERE value = ?)", f.tag);
  if (f.tradeId) add("EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id AND l.trade_id = ?)", f.tradeId);
  if (f.day) add("EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id AND l.day = ?)", f.day);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
    add("(n.title ILIKE ? ESCAPE '\\' OR n.body ILIKE ? ESCAPE '\\' OR n.tags ILIKE ? ESCAPE '\\')", like, like, like);
  }
  const rows = (await all(`SELECT n.* FROM notes n WHERE ${where.join(" AND ")} ORDER BY n.updated_at DESC, n.id DESC LIMIT 500`, ...args)) as Row[];
  return rows.map(toSummary);
}

async function linksOf(noteId: number): Promise<NoteLink[]> {
  const rows = (await all(`SELECT l.trade_id, l.day, t.symbol, t.opened_at FROM note_links l
      LEFT JOIN trades t ON t.id = l.trade_id
      WHERE l.note_id = ? AND (l.trade_id IS NULL OR t.deleted_at IS NULL) ORDER BY l.id`, noteId)) as { trade_id: number | null; day: string | null; symbol: string | null; opened_at: string | null }[];
  return rows.map((r) => (r.trade_id !== null ? { kind: "trade", tradeId: r.trade_id, day: null, label: `${r.symbol}, #${r.trade_id}` } : { kind: "day", tradeId: null, day: r.day, label: r.day as string }));
}

async function versionsOf(noteId: number): Promise<NoteVersion[]> {
  const rows = (await all("SELECT id, title, body, created_at FROM note_versions WHERE note_id = ? ORDER BY id DESC", noteId)) as { id: number; title: string; body: string; created_at: string }[];
  return rows.map((v) => ({ id: v.id, title: v.title, preview: previewOf(v.body, 120), createdAt: v.created_at }));
}

export async function getNote(userId: number, id: number): Promise<Note | null> {
  const r = (await one("SELECT * FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL", id, userId)) as Row | undefined;
  return r ? { ...toSummary(r), body: r.body, createdAt: r.created_at, links: await linksOf(id), versions: await versionsOf(id) } : null;
}

export const folderBelongs = async (userId: number, folderId: number) => Boolean((await one("SELECT 1 FROM note_folders WHERE id = ? AND user_id = ?", folderId, userId)));

/** Links to another user's trades are dropped, not stored. */
async function saveLinks(userId: number, noteId: number, links: NoteLinkInput[]) {
  await run("DELETE FROM note_links WHERE note_id = ?", noteId);
  const insert = "INSERT INTO note_links (note_id, trade_id, day) VALUES (?, ?, ?) ON CONFLICT DO NOTHING";
  for (const l of links) {
    if (l.kind === "day") (await run(insert, noteId, null, l.day));
    else if ((await one("SELECT 1 FROM trades WHERE id = ? AND user_id = ?", l.tradeId, userId))) (await run(insert, noteId, l.tradeId, null));
  }
}

export async function createNote(userId: number, n: NoteInput, at = now()): Promise<Note> {
  const id = await tx(async () => {
    const res = await insert("INSERT INTO notes (user_id, folder_id, title, body, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", userId, n.folderId, n.title, n.body, JSON.stringify(n.tags), at, at);
    const created = res;
    await saveLinks(userId, created, n.links);
    return created;
  });
  return await getNote(userId, id) as Note;
}

async function snapshot(noteId: number, title: string, body: string, at: string) {
  await run("INSERT INTO note_versions (note_id, title, body, created_at) VALUES (?, ?, ?, ?)", noteId, title, body, at);
  await run("DELETE FROM note_versions WHERE note_id = ? AND id NOT IN (SELECT id FROM note_versions WHERE note_id = ? ORDER BY id DESC LIMIT ?)", noteId, noteId, VERSIONS_KEPT);
}

/** Keeps what's being replaced, at most once per sitting. The clock is a parameter for the tests. */
export async function updateNote(userId: number, id: number, p: Partial<NoteInput>, at = now()): Promise<Note | null> {
  const cur = (await one("SELECT * FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL", id, userId)) as Row | undefined;
  if (!cur) return null;
  const title = p.title ?? cur.title;
  const body = p.body ?? cur.body;
  const changed = title !== cur.title || body !== cur.body;
  await tx(async () => {
    const last = (await one("SELECT MAX(created_at) AS at FROM note_versions WHERE note_id = ?", id)) as { at: string | null };
    if (shouldSnapshot(changed, last.at, at)) await snapshot(id, cur.title, cur.body, at);
    await run("UPDATE notes SET title = ?, body = ?, folder_id = ?, tags = ?, updated_at = ? WHERE id = ?", title, body, p.folderId === undefined ? cur.folder_id : p.folderId, p.tags ? JSON.stringify(p.tags) : cur.tags, at, id);
    if (p.links) await saveLinks(userId, id, p.links);
  });
  return getNote(userId, id);
}

/** What's there now is kept as a version first, so restoring can itself be undone. */
export async function restoreVersion(userId: number, id: number, versionId: number, at = now()): Promise<Note | null> {
  const cur = (await one("SELECT * FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL", id, userId)) as Row | undefined;
  const v = (await one("SELECT title, body FROM note_versions WHERE id = ? AND note_id = ?", versionId, id)) as { title: string; body: string } | undefined;
  if (!cur || !v) return null;
  await tx(async () => {
    await snapshot(id, cur.title, cur.body, at);
    await run("UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ?", v.title, v.body, at, id);
  });
  return getNote(userId, id);
}

/** Soft, so the page can offer undo. purgeDeleted removes them after 30 days, as it does trades. */
export async function setNoteDeleted(userId: number, id: number, deleted: boolean): Promise<boolean> {
  const changes = Number((await run("UPDATE notes SET deleted_at = ? WHERE id = ? AND user_id = ?", deleted ? now() : null, id, userId)));
  if (changes) await audit(userId, deleted ? "note.deleted" : "note.restored", "note", id);
  return changes > 0;
}

export const noteTags = async (userId: number): Promise<string[]> =>
  ((await all(`SELECT DISTINCT j.value AS tag FROM notes n, json_array_elements_text(n.tags::json) AS j(value) WHERE n.user_id = ? AND n.deleted_at IS NULL ORDER BY tag`, userId)) as { tag: string }[]).map((r) => r.tag);

// ---------- folders ----------

export interface NoteFolder {
  id: number;
  name: string;
  count: number;
}

export async function listFolders(userId: number): Promise<NoteFolder[]> {
  const rows = (await all(`SELECT f.id, f.name, (SELECT COUNT(*) FROM notes n WHERE n.folder_id = f.id AND n.deleted_at IS NULL) AS count
      FROM note_folders f WHERE f.user_id = ? ORDER BY f.name`, userId)) as unknown as NoteFolder[];
  return rows;
}

export const folderNameTaken = async (userId: number, name: string, exceptId = 0) => Boolean((await one("SELECT 1 FROM note_folders WHERE user_id = ? AND name = ? AND id != ?", userId, name, exceptId)));

export const createFolder = async (userId: number, name: string): Promise<number> => (await insert("INSERT INTO note_folders (user_id, name, created_at) VALUES (?, ?, ?)", userId, name, now()));

export const renameFolder = async (userId: number, id: number, name: string) => Number((await run("UPDATE note_folders SET name = ? WHERE id = ? AND user_id = ?", name, id, userId))) > 0;

/** Its notes stay, in no folder. */
export const deleteFolder = async (userId: number, id: number) => Number((await run("DELETE FROM note_folders WHERE id = ? AND user_id = ?", id, userId))) > 0;

// ---------- templates ----------

export const listTemplates = async (userId: number) => (await all("SELECT id, name, body FROM note_templates WHERE user_id = ? ORDER BY name", userId)) as { id: number; name: string; body: string }[];

export const templateNameTaken = async (userId: number, name: string) => Boolean((await one("SELECT 1 FROM note_templates WHERE user_id = ? AND name = ?", userId, name)));

export const createTemplate = async (userId: number, name: string, body: string) => (await insert("INSERT INTO note_templates (user_id, name, body, created_at) VALUES (?, ?, ?, ?)", userId, name, body, now()));

export const deleteTemplate = async (userId: number, id: number) => Number((await run("DELETE FROM note_templates WHERE id = ? AND user_id = ?", id, userId))) > 0;
