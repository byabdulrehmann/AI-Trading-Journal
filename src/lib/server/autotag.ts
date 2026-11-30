import "server-only";
import { ruleMatches, type RuleCondition, type TagRuleInput } from "@/lib/domain/autotag";
import { minutesToNews } from "@/lib/domain/econ";
import { zoneParts } from "@/lib/domain/zone";
import { all, insert, now, one, run, tx } from "./db";
import { audit } from "./repo/audit";
import { getSettings } from "./repo/settings";

export interface TagRule {
  id: number;
  tag: string;
  conditions: RuleCondition[];
  createdAt: string;
  /** Trades this rule has tagged. */
  tagged: number;
}

type Row = Record<string, unknown>;
const MAX_TAGS = 12;
const NEWS_WINDOW_MS = 24 * 3600_000;

export async function listRules(userId: number): Promise<TagRule[]> {
  return ((await all("SELECT r.*, (SELECT COUNT(*) FROM tag_rule_hits h WHERE h.rule_id = r.id) AS tagged FROM tag_rules r WHERE r.user_id = ? ORDER BY r.id", userId)) as Row[]).map((r) => ({
    id: r.id as number,
    tag: r.tag as string,
    conditions: JSON.parse(r.conditions as string),
    createdAt: r.created_at as string,
    tagged: r.tagged as number,
  }));
}

/**
 * Adds each matching rule's tag to the trade, once per rule. Only adds: a tag the trader removed
 * stays removed, and nothing else on the trade changes. Runs inside the caller's transaction.
 */
export async function applyRules(tradeId: number, rules?: TagRule[]): Promise<number> {
  const t = (await one("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL", tradeId)) as Row | undefined;
  if (!t) return 0;
  const userId = t.user_id as number;
  rules ??= await listRules(userId);
  const done = new Set(((await all("SELECT rule_id FROM tag_rule_hits WHERE trade_id = ?", tradeId)) as { rule_id: number }[]).map((r) => r.rule_id));
  const pending = rules.filter((r) => !done.has(r.id));
  if (!pending.length) return 0;

  const openedMs = Date.parse(t.opened_at as string);
  const p = zoneParts(openedMs, (await getSettings(userId)).timeZone || "UTC");
  const news = pending.some((r) => r.conditions.some((c) => c.field === "news"))
    ? ((await all(
        `SELECT at, all_day, impact, currency FROM economic_events WHERE user_id = ? AND impact = 'high' AND at BETWEEN ? AND ?
         UNION ALL SELECT at, 0, impact, currency FROM calendar_events WHERE impact = 'high' AND at BETWEEN ? AND ?`,
        userId, new Date(openedMs - NEWS_WINDOW_MS).toISOString(), new Date(openedMs + NEWS_WINDOW_MS).toISOString(),
        new Date(openedMs - NEWS_WINDOW_MS).toISOString(), new Date(openedMs + NEWS_WINDOW_MS).toISOString())) as Row[])
        .map((e) => ({ at: e.at as string, allDay: e.all_day === 1, impact: e.impact as string, currency: e.currency as string }))
    : [];
  const closed = t.status === "closed" && t.pnl_status === "ok";
  const facts = {
    symbol: t.symbol as string,
    side: t.side as string,
    session: t.session as string | null,
    weekday: p.weekday,
    hour: p.hour,
    closed,
    holdMinutes: closed ? (t.holding_minutes as number | null) : null,
    r: closed ? (t.r_multiple as number | null) : null,
    pnl: closed ? (t.net_pnl as number | null) : null,
    newsMinutes: minutesToNews(t.symbol as string, openedMs, news),
  };

  let added = 0;
  for (const rule of pending) {
    if (ruleMatches(rule.conditions, facts) !== true) continue;
    const tags = ((await all("SELECT g.name FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.trade_id = ? AND g.kind = 'custom'", tradeId)) as { name: string }[]).map((r) => r.name);
    // A full trade can't take one more: the trade form would refuse to save it. Tried again on the next change.
    if (!tags.includes(rule.tag) && tags.length >= MAX_TAGS) continue;
    await run("INSERT INTO tags (user_id, name, kind) VALUES (?, ?, 'custom') ON CONFLICT DO NOTHING", userId, rule.tag);
    const tag = (await one("SELECT id FROM tags WHERE user_id = ? AND name = ? AND kind = 'custom'", userId, rule.tag)) as { id: number };
    await run("INSERT INTO trade_tags (trade_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING", tradeId, tag.id);
    await run("INSERT INTO tag_rule_hits (rule_id, trade_id) VALUES (?, ?)", rule.id, tradeId);
    added++;
  }
  return added;
}

/** Runs the rules over every trade, for a new rule or new calendar events. Returns how many tags were added. */
export async function applyRulesToAll(userId: number): Promise<number> {
  const rules = await listRules(userId);
  if (!rules.length) return 0;
  const ids = (await all("SELECT id FROM trades WHERE user_id = ? AND deleted_at IS NULL", userId)) as { id: number }[];
  return tx(async () => {
    let n = 0;
    for (const { id } of ids) n += await applyRules(id, rules);
    return n;
  });
}

export async function createRule(userId: number, input: TagRuleInput): Promise<{ rule: TagRule; tagged: number }> {
  const id = (await insert("INSERT INTO tag_rules (user_id, tag, conditions, created_at) VALUES (?, ?, ?, ?)", userId, input.tag, JSON.stringify(input.conditions), now()));
  await audit(userId, "tag_rule.created", "tag_rule", id);
  const tagged = await applyRulesToAll(userId);
  return { rule: (await listRules(userId)).find((r) => r.id === id)!, tagged };
}

/** The tags it added stay on their trades. */
export async function deleteRule(userId: number, id: number): Promise<boolean> {
  const ok = (await run("DELETE FROM tag_rules WHERE id = ? AND user_id = ?", id, userId)) > 0;
  if (ok) await audit(userId, "tag_rule.deleted", "tag_rule", id);
  return ok;
}
