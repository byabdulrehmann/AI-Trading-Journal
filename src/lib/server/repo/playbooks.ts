import "server-only";
import { all, insert, now, one, run, tx } from "../db";
import { audit } from "./audit";
import { missedR, type MissedInput, type MissedTrade, type PlaybookInput, type PlaybookRule, type RuleGroup } from "@/lib/domain/playbooks";

export interface StoredPlaybook {
  id: number;
  name: string;
  description: string;
  rules: PlaybookRule[];
}

type Row = { id: number; name: string; description: string };

async function rulesOf(strategyId: number): Promise<PlaybookRule[]> {
  const rows = (await all("SELECT id, group_name, text FROM strategy_rules WHERE strategy_id = ? ORDER BY position, id", strategyId)) as { id: number; group_name: string; text: string }[];
  return rows.map((r) => ({ id: r.id, group: r.group_name as RuleGroup, text: r.text }));
}

const toPlaybook = async (r: Row): Promise<StoredPlaybook> => ({ id: r.id, name: r.name, description: r.description, rules: await rulesOf(r.id) });

export async function listPlaybooks(userId: number): Promise<StoredPlaybook[]> {
  const rows = (await all("SELECT s.id, s.name, s.description FROM strategies s WHERE s.user_id = ? ORDER BY s.name", userId)) as Row[];
  return Promise.all(rows.map(toPlaybook));
}

export async function getPlaybook(userId: number, id: number): Promise<StoredPlaybook | null> {
  const r = (await one("SELECT id, name, description FROM strategies WHERE id = ? AND user_id = ?", id, userId)) as Row | undefined;
  return r ? await toPlaybook(r) : null;
}

export const playbookNameTaken = async (userId: number, name: string, exceptId?: number) =>
  Boolean((await one("SELECT 1 FROM strategies WHERE user_id = ? AND name = ? AND id != ?", userId, name, exceptId ?? 0)));

/** Rules that keep their id keep their history. Rules left out go, and their answers with them. */
async function saveRules(strategyId: number, rules: PlaybookInput["rules"]) {
  const existing = new Set(((await all("SELECT id FROM strategy_rules WHERE strategy_id = ?", strategyId)) as { id: number }[]).map((r) => r.id));
  const kept = new Set(rules.flatMap((r) => (r.id && existing.has(r.id) ? [r.id] : [])));
  for (const id of existing) if (!kept.has(id)) (await run("DELETE FROM strategy_rules WHERE id = ?", id));
  for (const [position, r] of rules.entries()) {
    if (r.id && kept.has(r.id)) await run("UPDATE strategy_rules SET group_name = ?, text = ?, position = ? WHERE id = ?", r.group, r.text, position, r.id);
    else await run("INSERT INTO strategy_rules (strategy_id, group_name, text, position) VALUES (?, ?, ?, ?)", strategyId, r.group, r.text, position);
  }
}

export async function createPlaybook(userId: number, p: PlaybookInput): Promise<StoredPlaybook> {
  const id = await tx(async () => {
    const created = (await insert("INSERT INTO strategies (user_id, name, description, created_at) VALUES (?, ?, ?, ?)", userId, p.name, p.description, now()));
    await saveRules(created, p.rules);
    await audit(userId, "playbook.created", "strategy", created);
    return created;
  });
  return await getPlaybook(userId, id) as StoredPlaybook;
}

export async function updatePlaybook(userId: number, id: number, p: Partial<PlaybookInput>): Promise<StoredPlaybook | null> {
  const cur = await getPlaybook(userId, id);
  if (!cur) return null;
  await tx(async () => {
    await run("UPDATE strategies SET name = ?, description = ? WHERE id = ?", p.name ?? cur.name, p.description ?? cur.description, id);
    if (p.rules) await saveRules(id, p.rules);
  });
  return getPlaybook(userId, id);
}

/** The trades stay, with no playbook. */
export async function deletePlaybook(userId: number, id: number): Promise<boolean> {
  const changes = Number((await run("DELETE FROM strategies WHERE id = ? AND user_id = ?", id, userId)));
  if (changes) await audit(userId, "playbook.deleted", "strategy", id);
  return changes > 0;
}

// ---------- a trade's checklist ----------

export interface TradeChecklist {
  strategyId: number | null;
  strategy: string | null;
  reviewed: boolean;
  rules: (PlaybookRule & { checked: boolean })[];
}

export async function tradeChecklist(userId: number, tradeId: number): Promise<TradeChecklist | null> {
  const t = (await one("SELECT t.strategy_id, s.name FROM trades t LEFT JOIN strategies s ON s.id = t.strategy_id WHERE t.id = ? AND t.user_id = ? AND t.deleted_at IS NULL", tradeId, userId)) as { strategy_id: number | null; name: string | null } | undefined;
  if (!t) return null;
  if (t.strategy_id === null) return { strategyId: null, strategy: null, reviewed: false, rules: [] };
  const answers = new Map(((await all("SELECT rule_id, checked FROM trade_rule_checks WHERE trade_id = ?", tradeId)) as { rule_id: number; checked: number }[]).map((c) => [c.rule_id, c.checked === 1]));
  const rules = await rulesOf(t.strategy_id);
  return { strategyId: t.strategy_id, strategy: t.name, reviewed: rules.some((r) => answers.has(r.id)), rules: rules.map((r) => ({ ...r, checked: answers.get(r.id) ?? false })) };
}

/**
 * Stores an answer for every current rule, so a rule added later doesn't lower the score of a trade reviewed before
 * it existed. Null clears the answers. Ids that aren't this trade's rules are ignored.
 */
export async function saveChecklist(userId: number, tradeId: number, checked: number[] | null): Promise<TradeChecklist | null> {
  const list = await tradeChecklist(userId, tradeId);
  if (!list) return null;
  await tx(async () => {
    await run("DELETE FROM trade_rule_checks WHERE trade_id = ?", tradeId);
    if (checked) {
      const on = new Set(checked);
      const insert = "INSERT INTO trade_rule_checks (trade_id, rule_id, checked) VALUES (?, ?, ?)";
      for (const r of list.rules) (await run(insert, tradeId, r.id, on.has(r.id) ? 1 : 0));
    }
  });
  return tradeChecklist(userId, tradeId);
}

/** Answers on rules of each trade's current playbook. Changing a trade's playbook leaves old answers out of it. */
export async function checklistTotals(userId: number): Promise<Map<number, { done: number; total: number }>> {
  const rows = (await all(`SELECT t.id AS trade_id, COUNT(*) AS total, SUM(c.checked) AS done FROM trades t
      JOIN trade_rule_checks c ON c.trade_id = t.id
      JOIN strategy_rules r ON r.id = c.rule_id AND r.strategy_id = t.strategy_id
      WHERE t.user_id = ? GROUP BY t.id`, userId)) as { trade_id: number; total: number; done: number }[];
  return new Map(rows.map((r) => [r.trade_id, { done: r.done, total: r.total }]));
}

// ---------- missed trades ----------

type MissedRow = { id: number; strategy_id: number | null; symbol: string; side: "long" | "short"; at: string; entry_price: number; stop_price: number | null; exit_price: number | null; reason: string; created_at: string };

function toMissed(r: MissedRow): MissedTrade {
  const m = { strategyId: r.strategy_id, symbol: r.symbol, side: r.side, at: r.at, entryPrice: r.entry_price, stopPrice: r.stop_price, exitPrice: r.exit_price, reason: r.reason };
  return { ...m, id: r.id, r: missedR(m), createdAt: r.created_at };
}

export async function listMissed(userId: number): Promise<MissedTrade[]> {
  const rows = (await all("SELECT * FROM missed_trades WHERE user_id = ? ORDER BY at DESC, id DESC", userId)) as MissedRow[];
  return rows.map(toMissed);
}

export async function createMissed(userId: number, m: MissedInput): Promise<MissedTrade> {
  const res = await insert("INSERT INTO missed_trades (user_id, strategy_id, symbol, side, at, entry_price, stop_price, exit_price, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", userId, m.strategyId, m.symbol, m.side, new Date(m.at).toISOString(), m.entryPrice, m.stopPrice, m.exitPrice, m.reason, now());
  return toMissed((await one("SELECT * FROM missed_trades WHERE id = ?", res)) as MissedRow);
}

export const deleteMissed = async (userId: number, id: number) => Number((await run("DELETE FROM missed_trades WHERE id = ? AND user_id = ?", id, userId))) > 0;
