import "server-only";
import { all, insert, now, one, run } from "../db";
import type { ChatMessage, Memory, MemoryInput } from "@/lib/domain/types";
import { MemoryInput as MemorySchema } from "@/lib/domain/types";

type Row = Record<string, unknown>;

// ---------- memories ----------

function toMemory(r: Row): Memory {
  return {
    id: r.id as number,
    kind: r.kind as Memory["kind"],
    content: r.content as string,
    source: r.source as Memory["source"],
    evidenceTradeIds: JSON.parse(r.evidence_trade_ids as string),
    active: r.active === 1,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

export async function listMemories(userId: number, onlyActive = false): Promise<Memory[]> {
  const rows = (await all(`SELECT * FROM jarvis_memories WHERE user_id = ? ${onlyActive ? "AND active = 1" : ""} ORDER BY id DESC`, userId)) as Row[];
  return rows.map(toMemory);
}

export async function createMemory(userId: number, input: MemoryInput): Promise<Memory> {
  const m = MemorySchema.parse(input);
  const ts = now();
  const res = await insert("INSERT INTO jarvis_memories (user_id, kind, content, source, evidence_trade_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", userId, m.kind, m.content, m.source, JSON.stringify(m.evidenceTradeIds), ts, ts);
  return toMemory((await one("SELECT * FROM jarvis_memories WHERE id = ?", res)) as Row);
}

export async function updateMemory(userId: number, id: number, patch: { content?: string; kind?: Memory["kind"]; active?: boolean }): Promise<Memory | null> {
  const cur = (await one("SELECT * FROM jarvis_memories WHERE id = ? AND user_id = ?", id, userId)) as Row | undefined;
  if (!cur) return null;
  const m = toMemory(cur);
  const next = MemorySchema.parse({ ...m, ...patch });
  await run("UPDATE jarvis_memories SET kind = ?, content = ?, active = ?, updated_at = ? WHERE id = ?", next.kind, next.content, (patch.active ?? m.active) ? 1 : 0, now(), id);
  return toMemory((await one("SELECT * FROM jarvis_memories WHERE id = ?", id)) as Row);
}

export async function deleteMemory(userId: number, id: number): Promise<boolean> {
  return (await run("DELETE FROM jarvis_memories WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

export async function resetMemories(userId: number): Promise<number> {
  return Number((await run("DELETE FROM jarvis_memories WHERE user_id = ?", userId)));
}

// ---------- conversations ----------

export interface Conversation {
  id: number;
  title: string;
  createdAt: string;
  messageCount: number;
}

export async function listConversations(userId: number): Promise<Conversation[]> {
  const rows = (await all(
      `SELECT c.id, c.title, c.created_at, COUNT(m.id) AS n
       FROM jarvis_conversations c LEFT JOIN jarvis_messages m ON m.conversation_id = c.id
       WHERE c.user_id = ?
       GROUP BY c.id ORDER BY c.id DESC`,
    userId)) as Row[];
  return rows.map((r) => ({ id: r.id as number, title: r.title as string, createdAt: r.created_at as string, messageCount: r.n as number }));
}

export async function createConversation(userId: number, title: string): Promise<number> {
  const res = await insert("INSERT INTO jarvis_conversations (user_id, title, created_at) VALUES (?, ?, ?)", userId, title.slice(0, 80), now());
  return res;
}

export async function conversationExists(userId: number, id: number): Promise<boolean> {
  return Boolean((await one("SELECT 1 FROM jarvis_conversations WHERE id = ? AND user_id = ?", id, userId)));
}

export async function deleteConversation(userId: number, id: number): Promise<boolean> {
  return (await run("DELETE FROM jarvis_conversations WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

export async function deleteAllConversations(userId: number): Promise<number> {
  return Number((await run("DELETE FROM jarvis_conversations WHERE user_id = ?", userId)));
}

function toMessage(r: Row): ChatMessage {
  return {
    id: r.id as number,
    conversationId: r.conversation_id as number,
    role: r.role as ChatMessage["role"],
    content: r.content as string,
    provider: (r.provider as string | null) ?? null,
    model: (r.model as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

export async function listMessages(conversationId: number, limit?: number): Promise<ChatMessage[]> {
  const rows = (
    limit
      ? (await all("SELECT * FROM (SELECT * FROM jarvis_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id", conversationId, limit))
      : (await all("SELECT * FROM jarvis_messages WHERE conversation_id = ? ORDER BY id", conversationId))
  ) as Row[];
  return rows.map(toMessage);
}

export async function addMessage(
  conversationId: number,
  role: ChatMessage["role"],
  content: string,
  provider: string | null = null,
  model: string | null = null,
): Promise<ChatMessage> {
  const res = await insert("INSERT INTO jarvis_messages (conversation_id, role, content, provider, model, created_at) VALUES (?, ?, ?, ?, ?, ?)", conversationId, role, content, provider, model, now());
  return toMessage((await one("SELECT * FROM jarvis_messages WHERE id = ?", res)) as Row);
}
