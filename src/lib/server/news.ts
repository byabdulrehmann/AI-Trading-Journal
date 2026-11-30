import "server-only";
import { eventApplies, type EventData } from "@/lib/domain/econ";
import { applyRulesToAll } from "./autotag";
import { all, claim, deleteSetting, getSetting, now, putSetting, run, tx } from "./db";
import { MarketDataError, marketData } from "./market/provider";
import { audit } from "./repo/audit";
import { getTrade } from "./repo/journal";

export interface EconomicEvent extends EventData {
  id: number;
  /** "provider": the site's shared calendar, the same for everyone, which a user can't edit or delete. */
  source: "manual" | "csv" | "provider";
}

type Row = Record<string, unknown>;
const toEvent = (r: Row): EconomicEvent => ({
  id: r.id as number,
  at: r.at as string,
  allDay: r.all_day === 1,
  currency: r.currency as string,
  title: r.title as string,
  impact: r.impact as EventData["impact"],
  actual: r.actual as string,
  forecast: r.forecast as string,
  previous: r.previous as string,
  source: r.source as EconomicEvent["source"],
});

/** The user's own events and the shared calendar's. Shared ones carry negative ids, so no user id ever matches them. */
export async function listEvents(userId: number, from?: string, to?: string): Promise<EconomicEvent[]> {
  const [a, b] = [from ?? "0000", to ?? "9999"];
  return ((await all(
    `SELECT id, at, all_day, currency, title, impact, actual, forecast, previous, source FROM economic_events WHERE user_id = ? AND at >= ? AND at <= ?
     UNION ALL
     SELECT -id, at, 0, currency, title, impact, actual, forecast, previous, 'provider' FROM calendar_events WHERE at >= ? AND at <= ?
     ORDER BY at, currency, title`, userId, a, b, a, b)) as Row[]).map(toEvent);
}

const insert = async (userId: number, e: EventData, source: string) =>
  (await run(`INSERT INTO economic_events (user_id, at, all_day, currency, title, impact, actual, forecast, previous, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, at, currency, title) DO NOTHING`, userId, e.at, e.allDay ? 1 : 0, e.currency, e.title, e.impact, e.actual, e.forecast, e.previous, source, now())) > 0;

export async function createEvent(userId: number, e: EventData): Promise<{ ok: true; tagged: number } | { ok: false; reason: string }> {
  if (!await insert(userId, e, "manual")) return { ok: false, reason: "That event is already in your calendar at that time." };
  return { ok: true, tagged: await applyRulesToAll(userId) };
}

/** Adds the events not already there; the same event at the same time is skipped, so a file can be imported twice. */
export async function importEvents(userId: number, events: EventData[]): Promise<{ added: number; skipped: number; tagged: number }> {
  const added = await tx(async () => {
    let n = 0;
    for (const e of events) if (await insert(userId, e, "csv")) n++;
    return n;
  });
  await audit(userId, "events.imported", undefined, undefined, { added });
  return { added, skipped: events.length - added, tagged: added ? await applyRulesToAll(userId) : 0 };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const CHECKED = "calendar:checked";
const ERROR = "calendar:error";

/**
 * Refreshes the shared calendar from the market-data provider: at most once an hour across every server, from 35 days
 * back (for the surprise scores) to two weeks ahead. Never throws: a failure is remembered and shown, and the events
 * already saved stay. shortcut: trades already in a journal aren't re-tagged when new releases arrive; they are when
 * a rule is saved or a trade is added. Re-tag on arrival if news tags on older trades come up short.
 */
export async function refreshCalendar(): Promise<{ source: string | null; checkedAt: string | null; error: string | null }> {
  const provider = marketData();
  if (!provider) return { source: null, checkedAt: null, error: null };
  if (await claim("calendar", HOUR_MS)) {
    try {
      const events = await provider.calendar(new Date(Date.now() - 35 * DAY_MS).toISOString(), new Date(Date.now() + 14 * DAY_MS).toISOString());
      await tx(async () => {
        for (const e of events)
          await run(`INSERT INTO calendar_events (at, currency, title, impact, actual, forecast, previous, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (at, currency, title) DO UPDATE SET impact = excluded.impact, actual = excluded.actual, forecast = excluded.forecast, previous = excluded.previous, updated_at = excluded.updated_at`,
            e.at, e.currency, e.title, e.impact, e.actual, e.forecast, e.previous, now());
      });
      await putSetting(CHECKED, now());
      await deleteSetting(ERROR);
    } catch (err) {
      await putSetting(ERROR, err instanceof MarketDataError ? err.message : `Couldn't read the calendar from ${provider.name} just now.`).catch(() => {});
    }
  }
  return { source: provider.name, checkedAt: await getSetting(CHECKED), error: await getSetting(ERROR) };
}

export async function deleteEvent(userId: number, id: number): Promise<boolean> {
  return (await run("DELETE FROM economic_events WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

export async function deleteAllEvents(userId: number): Promise<number> {
  return Number((await run("DELETE FROM economic_events WHERE user_id = ?", userId)));
}

const HOUR = 3600_000;

/** Events for the trade's symbol from an hour before it opened to an hour after it closed. */
export async function eventsNearTrade(userId: number, tradeId: number): Promise<EconomicEvent[] | null> {
  const t = await getTrade(userId, tradeId);
  if (!t) return null;
  const from = new Date(Date.parse(t.openedAt) - HOUR).toISOString();
  const to = new Date(Date.parse(t.closedAt ?? t.openedAt) + HOUR).toISOString();
  return (await listEvents(userId, from, to)).filter((e) => !e.allDay && eventApplies(t.symbol, e.currency));
}
