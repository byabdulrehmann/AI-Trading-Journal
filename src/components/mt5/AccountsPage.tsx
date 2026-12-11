"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { dateTime, money, toneOf, zoneName } from "@/lib/client/format";
import { Badge, Button, EmptyState, Field, Notice, PageHeader, Spinner, cx, inputClass } from "@/components/ui";
import type { ConnectionStatus } from "@/lib/server/repo/mt5";

interface PlainAccount {
  id: number;
  name: string;
  broker: string;
  currency: string;
  source: string;
  archived: boolean;
}

interface Position {
  broker_position_id: string;
  symbol: string;
  side: string;
  volume: number;
  price_open: number;
  price_current: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  swap: number | null;
  profit: number | null;
  opened_at: string | null;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

function age(seconds: number | null) {
  if (seconds === null) return "never";
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

function StateWords({ c }: { c: ConnectionStatus }) {
  if (c.state === "disconnected") return <Badge>Waiting for the connector</Badge>;
  if (c.state === "error") return <Badge tone="loss">Error</Badge>;
  if (c.stale) return <Badge tone="warn">Stale</Badge>;
  return <Badge>Connected</Badge>;
}

function Figure({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 border-t border-line py-1.5 pr-3">
      <dt className="text-[12.5px] text-muted">{label}</dt>
      <dd className={cx("num text-[15px]", tone ?? "text-ink")}>{value}</dd>
    </div>
  );
}

interface Token {
  id: number;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/**
 * Connecting MT5: a token made here, and the connector (an Expert Advisor) the user runs in their own terminal. No MT5
 * password ever reaches the site; the connector reads the account it runs in and sends it with the token.
 */
function ConnectorSetup({ onChange }: { onChange: () => void }) {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = typeof window === "undefined" ? "" : window.location.origin;

  const load = useCallback(() => api<{ tokens: Token[] }>("/api/connectors").then((r) => setTokens(r.tokens), (e) => setError(message(e))), []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function make(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>("/api/connectors", { method: "POST", json: { label } });
      setFresh(r.token);
      setLabel("");
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(t: Token) {
    if (!confirm(`Revoke ${t.label ? `"${t.label}"` : "this token"}? A connector using it stops sending from its next report. Trades already here stay.`)) return;
    try {
      await api(`/api/connectors/${t.id}`, { method: "DELETE" });
      await load();
      onChange();
    } catch (err) {
      setError(message(err));
    }
  }

  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-3 border-t border-line py-5 lg:grid-cols-[15rem_minmax(0,1fr)]" data-testid="connector-setup">
      <div>
        <h2 className="text-[15px] font-medium text-ink">Connect MetaTrader 4 or 5</h2>
        <p className="mt-0.5 text-[13px] text-muted">A small connector in your own MetaTrader sends closed trades, open positions and balance every minute. It works with any MT4 or MT5 broker or prop firm. It can&apos;t trade, and no password is ever sent.</p>
      </div>
      <div className="min-w-0 space-y-4">
        <ol className="max-w-3xl list-decimal space-y-2 pl-5 text-[13.5px] text-ink-soft">
          <li>Make a connector token below and copy it. It&apos;s shown once. One token works for MT4 and MT5.</li>
          <li>
            <a href="/connectors/JournalSync.mq5" download className="font-medium text-ink underline underline-offset-2">Download the connector</a> for MT5, or{" "}
            <a href="/connectors/JournalSync.mq4" download className="font-medium text-ink underline underline-offset-2">the MT4 connector</a>. In MetaTrader, open File &gt; Open Data Folder, put it in <span className="font-mono text-[12.5px]">MQL5\Experts</span> (MT5) or <span className="font-mono text-[12.5px]">MQL4\Experts</span> (MT4), then open it in MetaEditor and press Compile.
          </li>
          <li>In MetaTrader, open Tools &gt; Options &gt; Expert Advisors, tick &ldquo;Allow WebRequest for listed URL&rdquo; and add <span className="break-all font-mono text-[12.5px] text-ink">{address}</span>.</li>
          <li>MT4 only: in the Account History tab, right-click and choose All History, so the connector can see your whole history.</li>
          <li>Drag JournalSync onto any one chart and paste this address and your token. Keep MetaTrader running: the first report brings in your history, then it reports every minute. Once a day it also sends your broker&apos;s daily prices for the Market page&apos;s markets, kept for your account only. Already running an older copy? Download it again to get the daily prices.</li>
        </ol>

        {fresh && (
          <Notice tone="info">
            <span className="block font-medium">Your new token. Copy it now: it won&apos;t be shown again.</span>
            <span className="mt-1 block break-all font-mono text-[12.5px]" data-testid="fresh-token">{fresh}</span>
            <span className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => void navigator.clipboard?.writeText(fresh)}>Copy</Button>
              <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>Done</Button>
            </span>
          </Notice>
        )}

        <form onSubmit={make} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Name (optional)" hint="Which terminal it's for, such as Office PC" className="sm:w-64">
            {(p) => <input {...p} className={inputClass} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <Button type="submit" variant="primary" disabled={busy} className="sm:mb-5">{busy ? "Making it" : "Make a connector token"}</Button>
        </form>
        {error && <p role="alert" className="border-l-2 border-loss bg-loss-soft px-3 py-2 text-[13px]">{error}</p>}

        {tokens && tokens.length > 0 && (
          <ul className="divide-y divide-line border-y border-line text-[13.5px]" aria-label="Connector tokens">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                <span className="min-w-0">
                  <span className="text-ink">{t.label || "Connector token"}</span>
                  <span className="ml-2 text-[12.5px] text-muted">made {dateTime(t.createdAt)}, {t.lastUsedAt ? `last report ${dateTime(t.lastUsedAt)}` : "not used yet"}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void revoke(t)} aria-label={`Revoke ${t.label || "connector token"}`}>Revoke</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const POSITION_HEADS: [string, boolean][] = [["Symbol", false], ["Side", false], ["Lots", true], ["Open", true], ["Last price", true], ["Stop", true], ["Target", true], ["Swap", true], ["Floating P&L", true], ["Opened", true]];

function PositionsTable({ accountId, currency, syncKey }: { accountId: number; currency: string; syncKey: string | null }) {
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ positions: Position[] }>(`/api/mt5/positions?accountId=${accountId}`)
      .then((r) => live && (setPositions(r.positions), setError(null)))
      .catch((e) => live && setError(message(e)));
    return () => {
      live = false;
    };
  }, [accountId, syncKey]);

  if (error) return <p className="text-[13px] text-loss">{error}</p>;
  if (!positions) return <Spinner label="Loading open positions" />;
  if (positions.length === 0) return <p className="text-[13px] text-muted">No open positions at the last report.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-[13px]">
        <thead className="text-left text-[12.5px] text-muted">
          <tr className="border-b border-line">
            {POSITION_HEADS.map(([h, right], i) => <th key={h} scope="col" className={cx("py-1.5 pr-3 font-normal whitespace-nowrap", right && "text-right", i === 0 && "sticky left-0 bg-canvas")}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.broker_position_id} className="border-b border-line">
              <td className="sticky left-0 bg-canvas py-1.5 pr-3 text-ink">{p.symbol}</td>
              <td className="py-1.5 pr-3 capitalize">{p.side}</td>
              <td className="num py-1.5 pr-3 text-right">{p.volume}</td>
              <td className="num py-1.5 pr-3 text-right">{p.price_open}</td>
              <td className="num py-1.5 pr-3 text-right">{p.price_current ?? "—"}</td>
              <td className="num py-1.5 pr-3 text-right">{p.stop_loss ?? "—"}</td>
              <td className="num py-1.5 pr-3 text-right">{p.take_profit ?? "—"}</td>
              <td className="num py-1.5 pr-3 text-right">{money(p.swap, currency)}</td>
              <td className={cx("num py-1.5 pr-3 text-right", toneOf(p.profit))}>{money(p.profit, currency, true)}</td>
              <td className="num py-1.5 text-right whitespace-nowrap">{dateTime(p.opened_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConnectionCard({ c }: { c: ConnectionStatus }) {
  const currency = c.currency ?? "USD";
  const connected = c.state !== "disconnected";
  // Without a snapshot there is nothing to show, and a blank is more honest than a zero.
  const v = (n: number | null) => money(n, currency);

  return (
    <section className="border-t border-line py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="text-[15px] font-medium text-ink">{c.accountName}</h2>
          <p className="text-[13px] text-muted"><span className="num">{c.login}</span> on {c.server}</p>
        </div>
        <StateWords c={c} />
      </div>
      <div className="mt-3 space-y-3">
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
          <div className="flex gap-1.5"><dt className="text-muted">Last report, {zoneName()}</dt><dd className="num text-ink">{dateTime(c.lastSuccessAt)}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted">Data age</dt><dd className={cx("num", c.stale ? "font-medium text-warn" : "text-ink")}>{age(c.dataAgeSeconds)}</dd></div>
        </dl>
        {c.stale && connected && c.lastSuccessAt && <Notice>These figures are from the connector&apos;s last report and may be out of date. Check that MT5 is running with JournalSync on a chart.</Notice>}
        {c.lastError && <p role="alert" className="border-l-2 border-loss bg-loss-soft px-3 py-2 text-[13px]">{c.lastError}</p>}
        {c.syncNote && <p className="text-[13px] text-muted">{c.syncNote}</p>}

        {connected && c.snapshotAt && (
          <dl className={cx("grid grid-cols-2 sm:grid-cols-4", c.stale && "opacity-60")}>
            <Figure label="Balance" value={v(c.balance)} />
            <Figure label="Equity" value={v(c.equity)} />
            <Figure label="Margin" value={v(c.margin)} />
            <Figure label="Free margin" value={v(c.marginFree)} />
            <Figure label="Margin level" value={c.marginLevel ? `${c.marginLevel.toFixed(0)}%` : "—"} />
            <Figure label="Leverage" value={c.leverage ? `1:${c.leverage}` : "—"} />
            <Figure label="Currency" value={c.currency ?? "—"} />
            <Figure label="Floating P&L" value={money(c.floatingPnl, currency, true)} tone={toneOf(c.floatingPnl)} />
          </dl>
        )}

        {!connected && <p className="text-[13px] text-muted">No report from this account yet. Past trades stay in your journal. Set up the connector above in this account&apos;s MT5, and it picks up from here.</p>}
      </div>
      {connected && c.snapshotAt && (
        <div className="mt-4">
          <h3 className="pb-1 text-[13px] font-medium text-ink-soft">Open positions</h3>
          <PositionsTable accountId={c.accountId} currency={currency} syncKey={c.lastSuccessAt} />
        </div>
      )}
    </section>
  );
}

export function AccountsPage() {
  const [connections, setConnections] = useState<ConnectionStatus[] | null>(null);
  const [accounts, setAccounts] = useState<PlainAccount[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([api<{ connections: ConnectionStatus[] }>("/api/mt5/status"), api<{ accounts: PlainAccount[] }>("/api/accounts")]);
      setConnections(s.connections);
      setAccounts(a.accounts);
      setError(null);
    } catch (err) {
      setError(message(err));
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  const linked = new Set(connections?.map((c) => c.accountId));
  const others = accounts.filter((a) => !linked.has(a.id) && a.source !== "backtest");

  return (
    <>
      <PageHeader title="Accounts" description="Your trading accounts, and MT5 accounts reporting through the connector." />
      {error && <p role="alert" className="mb-4 border-l-2 border-loss bg-loss-soft px-3 py-2 text-[13px]">{error}</p>}
      {!connections && !error && <Spinner label="Reading your connections" />}
      {connections?.map((c) => <ConnectionCard key={c.accountId} c={c} />)}
      {connections?.length === 0 && <EmptyState title="No MT5 account connected" body="Set up the connector below to bring in an account's trades, balance and open positions automatically." />}
      {connections && <ConnectorSetup onChange={load} />}
      {others.length > 0 && (
        <section className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-3 border-t border-line py-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <div>
            <h2 className="text-[15px] font-medium text-ink">Other accounts</h2>
            <p className="mt-0.5 text-[13px] text-muted">Filled in by hand or by file import.</p>
          </div>
          <ul className="min-w-0 divide-y divide-line border-y border-line text-[13.5px]">
            {others.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate text-ink">{a.name}{a.broker ? `, ${a.broker}` : ""}</span>
                <span className="flex items-center gap-2 text-muted">{a.archived && <Badge>Archived</Badge>}<span className="num">{a.currency}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
