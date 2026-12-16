"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { useApp } from "@/lib/client/app-state";
import type { Positioning as Data } from "@/lib/server/market/cot";
import { FACTOR_LABELS } from "@/lib/domain/macro";
import { carryFor, rankByCarry } from "@/lib/domain/carry";
import { Sparkline } from "@/components/charts";
import { Button, Card, CardHeader, Notice, Spinner, cx } from "@/components/ui";

const signed = (n: number, digits = 0) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: digits })}`;

/** −1…+1 as a bar growing left or right from the middle. */
function ScoreBar({ score }: { score: number }) {
  const w = Math.min(50, Math.abs(score) * 50);
  return (
    <span aria-hidden className="relative block h-1.5 w-20 rounded-full bg-line">
      <span className="absolute inset-y-0 left-1/2 w-px bg-muted" />
      <span className={cx("absolute inset-y-0 rounded-full", score >= 0 ? "left-1/2 bg-profit" : "right-1/2 bg-loss")} style={{ width: `${w}%` }} />
    </span>
  );
}

/** The instruments with their latest prices, and the scorecard: CFTC positioning, FRED macro, the user's calendar and the provider's daily prices. */
export function Positioning() {
  const isAdmin = !!useApp().user?.isAdmin;
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Data>("/api/market/positioning").then(setData).catch((e) => setError(e.message));
  }, []);

  // Daily prices are read from the provider in the background: ask again until they're in.
  const reading = data?.prices.status === "reading";
  useEffect(() => {
    if (!reading) return;
    const id = setTimeout(() => api<Data>("/api/market/positioning").then(setData).catch(() => {}), 10_000);
    return () => clearTimeout(id);
  }, [reading, data]);

  return (
    <>
    {data && <TopSetups data={data} />}
    {data && <Instruments data={data} />}
    <Card className="mb-6" data-testid="positioning">
      <CardHeader
        title="Speculator positioning"
        subtitle={data?.asOf ? `CFTC Commitments of Traders, positions as of ${new Date(data.asOf + "T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}. Real data, updated weekly.` : "CFTC Commitments of Traders, updated weekly."}
      />
      {error && <Notice tone="loss">Couldn&rsquo;t load positioning: {error}</Notice>}
      {!data && !error && <Spinner label="Loading the CFTC report" />}
      {data?.notice && <Notice>{data.notice}</Notice>}
      {data && data.assets.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-6 xl:grid-cols-[18rem_minmax(0,1fr)]">
          <section>
            <h3 className="mb-1 text-[13px] font-medium text-muted">Scorecard</h3>
            <ul className="divide-y divide-line border-t border-line">
              {data.pairs.map((p) => (
                <li key={p.symbol} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 text-[13.5px]">
                  <span className="font-medium">{p.symbol}</span>
                  <span className="flex items-center gap-2">
                    <ScoreBar score={p.score} />
                    <ScoreHistory points={data.history[p.symbol]} />
                  </span>
                  <span className="text-right text-ink-soft"><span className="capitalize">{p.bias}</span> <span className="num">{signed(p.score, 2)}</span></span>
                  {(p.macro !== null || p.surprise !== null || p.seasonal !== null || p.trend !== null) && (
                    <span className="col-span-3 text-[12px] text-muted">
                      Positioning <span className="num">{signed(p.cot, 2)}</span>
                      {p.macro !== null && <>, macro <span className="num">{signed(p.macro, 2)}</span></>}
                      {p.surprise !== null && <>, surprises <span className="num">{signed(p.surprise, 2)}</span></>}
                      {p.seasonal !== null && <>, seasonality <span className="num">{signed(p.seasonal, 2)}</span></>}
                      {p.trend !== null && <>, trend <span className="num">{signed(p.trend, 2)}</span></>}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section className="min-w-0 overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <caption className="sr-only">Large speculators&rsquo; net position in each market</caption>
              <thead className="text-left text-[12.5px] text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="py-1.5 pr-3 font-normal">Market</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-normal" title="Net long minus short, as a share of all open contracts">Net</th>
                  <th scope="col" className="hidden py-1.5 pr-3 text-right font-normal sm:table-cell">This week</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-normal" title="Where this week's net sits between its 3-year low (0) and high (100)">COT index</th>
                  <th scope="col" className="hidden py-1.5 font-normal md:table-cell"><span className="sr-only">Net position over the last year</span></th>
                </tr>
              </thead>
              <tbody>
                {data.assets.map((a) => (
                  <tr key={a.key} className="border-b border-line">
                    <td className="py-1.5 pr-3">
                      <span className="font-medium">{a.key}</span> <span className="text-[12.5px] text-muted">{a.name}</span>
                      {a.date !== data.asOf && <span className="block text-[12px] text-warn">Last report {a.date}</span>}
                    </td>
                    <td className="num py-1.5 pr-3 text-right">{signed(a.netPct, 1)}%</td>
                    <td className={cx("num hidden py-1.5 pr-3 text-right sm:table-cell", a.weeklyChange === null ? "text-[12.5px] text-muted" : a.weeklyChange > 0 ? "text-profit" : a.weeklyChange < 0 ? "text-loss" : "text-muted")} title={a.weeklyChange === null ? "The report a week before is missing" : undefined}>
                      {a.weeklyChange === null ? "not available" : signed(a.weeklyChange)}
                    </td>
                    <td className="num py-1.5 pr-3 text-right">
                      {a.cotIndex}
                      {a.crowded && <span className="ml-1.5 text-[12px] text-warn">crowded</span>}
                    </td>
                    <td className="hidden py-1.5 md:table-cell"><Sparkline values={a.history} up={(a.weeklyChange ?? 0) >= 0} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
      {data?.macro.notice && <div className="mt-4"><Notice>{data.macro.notice}</Notice></div>}
      {data && data.macro.currencies.length > 0 && <MacroTable macro={data.macro} />}
      {data && data.macro.currencies.length > 0 && <CarryTable data={data} />}
      {data && <SurpriseTable surprises={data.surprises} />}
      {data && <PricesTable prices={data.prices} />}
      {data && !data.macro.configured && (
        <p className="mt-4 text-[13px] text-ink-soft">
          Add a free FRED key in {isAdmin ? <Link href="/admin/market-data" className="underline underline-offset-2">Admin, Market data</Link> : "Admin, Market data"} to blend each economy&rsquo;s interest rate, growth and jobs into the pairs. Only an administrator can add it.
        </p>
      )}
      {data && (
        <p className="mt-4 text-[12.5px] text-muted">
          Positioning is non-commercial (large speculator) futures positions. A pair scores its base against its quote: positive means speculators, and whatever else is scored, favour the base. Oil, the indices and bitcoin score on their own positioning, seasonality and trend. The line beside each score is its saved daily score, kept from your first look each day.{data.surprises.some((x) => x.score !== null) && " Surprises weigh each release from the last 30 days on your calendar as a beat or a miss against its forecast, high impact three times low; for unemployment and jobless claims, lower is the beat."}{data.prices.pairs.length > 0 && " Seasonality is how this calendar month went in past full years (at least five); trend is where the latest close sits against its 20, 50 and 200-day averages."}{data.macro.currencies.length > 0 && " Macro compares the eight economies with each other: higher rates, hikes, growth and falling unemployment score higher. FRED has no current euro area unemployment rate, so the euro is scored without it."} Crowded means the top or bottom tenth of the 3-year range, where positioning has the least room left. Context for your review, not a signal to trade.
        </p>
      )}
      {data && (
        <p className="mt-3 text-[12.5px] text-muted" data-testid="not-included">
          Not included: retail sentiment, options positioning and flow, investor surveys, and surprises against consensus forecasts. Each needs paid data, so it&rsquo;s left out rather than estimated.
        </p>
      )}
      {data && data.macro.currencies.length > 0 && (
        <p className="mt-3 text-[12px] text-muted" data-testid="fred-notice">
          This product uses the FRED&reg; API but is not endorsed or certified by the Federal Reserve Bank of St. Louis. Macro series: Board of Governors of the Federal Reserve System and U.S. Bureau of Labor Statistics; Organization for Economic Co-operation and Development, Main Economic Indicators; Eurostat, &copy; European Union; European Central Bank. Retrieved from FRED, Federal Reserve Bank of St. Louis.
        </p>
      )}
      {data && data.macro.currencies.some((c) => c.factors.some((f) => f.id === "inflation" && f.value !== null)) && (
        <p className="mt-3 text-[12px] text-muted" data-testid="inflation-credits">
          Inflation, retrieved through DBnomics: U.S. Bureau of Economic Analysis (PCE price index); Eurostat; Office for National Statistics, licensed under the Open Government Licence v3.0; Consumer Price Index (Statistics Bureau, Ministry of Internal Affairs and Communications), turned into a year-on-year change by us; Swiss Federal Statistical Office; Statistics Canada, Consumer Price Index, reproduced and distributed on an &ldquo;as is&rdquo; basis with the permission of Statistics Canada; Australian Bureau of Statistics, via the Reserve Bank of Australia; Stats NZ; OECD. Euro area unemployment: Eurostat.
        </p>
      )}
    </Card>
    </>
  );
}

/** Gold first, then the pairs you follow, then the rest: last close, its change, a month of closes and the pair's bias. */
function Instruments({ data }: { data: Data }) {
  const { settings, saveSettings } = useApp();
  const followed = settings?.followedInstruments ?? [];
  const toggle = (s: string) => void saveSettings({ followedInstruments: followed.includes(s) ? followed.filter((x) => x !== s) : [...followed, s] });
  const rank = (s: string) => (s === "XAUUSD" ? 2 : followed.includes(s) ? 1 : 0);
  const rows = [...data.prices.pairs].sort((a, b) => rank(b.symbol) - rank(a.symbol));
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 5 : 2, minimumFractionDigits: n < 10 ? 4 : 2 });
  return (
    <Card className="mb-6" data-testid="instruments">
      <CardHeader title="Instruments" subtitle={data.prices.source ? `Daily closes from ${data.prices.source}. Bias is the pair's score below, not a signal to trade.` : "Latest prices and each pair's bias."} />
      {!rows.length ? (
        <p className="text-[13px] text-ink-soft">{data.prices.status === "reading" ? "Reading daily prices…" : (data.prices.notice ?? "No prices yet.")}</p>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-[13.5px]">
            <caption className="sr-only">Instruments with their last daily close, its change and the pair&rsquo;s bias</caption>
            <thead className="text-left text-[12.5px] text-muted">
              <tr className="border-b border-line">
                <th scope="col" className="py-1.5 pr-3 font-normal">Instrument</th>
                <th scope="col" className="hidden py-1.5 pr-3 font-normal sm:table-cell"><span className="sr-only">The last 30 daily closes</span></th>
                <th scope="col" className="py-1.5 pr-3 text-right font-normal">Last</th>
                <th scope="col" className="py-1.5 pr-3 font-normal">Bias</th>
                <th scope="col" className="py-1.5 font-normal"><span className="sr-only">Follow</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const pair = data.pairs.find((x) => x.symbol === p.symbol);
                const isFollowed = followed.includes(p.symbol);
                return (
                  <tr key={p.symbol} className="border-b border-line">
                    <td className="py-1.5 pr-3">
                      <span className="font-medium">{p.symbol}</span>
                      {isFollowed && <span className="ml-2 text-[12px] text-ink-soft">Following</span>}
                    </td>
                    <td className="hidden py-1.5 pr-3 sm:table-cell">{p.recent.length > 1 && <Sparkline values={p.recent} up={(p.changePct ?? 0) >= 0} />}</td>
                    <td className="num whitespace-nowrap py-1.5 pr-3 text-right">
                      <div>{fmt(p.last)}</div>
                      {p.changePct !== null && <div className={cx("text-[12.5px]", p.changePct >= 0 ? "text-profit" : "text-loss")}>{p.changePct >= 0 ? "+" : "−"}{Math.abs(p.changePct).toFixed(2)}%</div>}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-3">{pair ? <><span className="capitalize">{pair.bias}</span> <span className="num text-ink-soft">{signed(pair.score, 2)}</span></> : <span className="text-muted">not scored</span>}</td>
                    <td className="py-1.5 text-right"><Button size="sm" variant="ghost" onClick={() => toggle(p.symbol)} aria-label={`${isFollowed ? "Unfollow" : "Follow"} ${p.symbol}`}>{isFollowed ? "Unfollow" : "Follow"}</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** A heatmap cell: stronger shade for a reading further from the other economies'. */
const tint = (score: number | null) => (score === null || Math.abs(score) < 0.15 ? undefined : score > 0 ? (score >= 0.5 ? "bg-profit-strong" : "bg-profit-soft") : score <= -0.5 ? "bg-loss-strong" : "bg-loss-soft");

/** A market's saved daily scores, once there are at least two. */
function ScoreHistory({ points }: { points?: { date: string; score: number }[] }) {
  if (!points || points.length < 2) return null;
  const last = points.at(-1)!;
  return (
    <span title={`Daily score since ${points[0].date}: ${signed(points[0].score, 2)} then, ${signed(last.score, 2)} now`}>
      <Sparkline values={points.map((p) => p.score)} up={last.score >= points[0].score} />
    </span>
  );
}

/** The strongest scores whose parts mostly agree, with why. */
function TopSetups({ data }: { data: Data }) {
  return (
    <Card className="mb-6" data-testid="top-setups">
      <CardHeader title="Top setups" subtitle="The strongest scores below where most parts agree. Context for your review, not a signal to trade." />
      {!data.setups.length ? (
        <p className="text-[13px] text-ink-soft">No market has a strong score with most of its parts agreeing right now.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-3">
          {data.setups.map((s) => (
            <li key={s.symbol} className="rounded-card border border-line p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{s.symbol}</span>
                <span className={cx("text-[13px]", s.bias === "bullish" ? "text-profit" : "text-loss")}><span className="capitalize">{s.bias}</span> <span className="num">{signed(s.score, 2)}</span></span>
              </div>
              <p className="mt-1 text-[12.5px] text-ink-soft">{s.agree} of {s.of} parts agree: {s.reasons.join(", ")}.</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const reading = (v: number | null, unit: string) => (v === null ? "not available" : `${unit === "%" ? `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}` : signed(v, 2)}${unit}`);

/** Each economy's FRED readings and where they rank. */
function MacroTable({ macro }: { macro: Data["macro"] }) {
  const units: Record<string, string> = { rate: "%", rateTrend: " pt", growth: "%", jobs: " pt", inflation: "%" };
  return (
    <section className="mt-6 min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-[13px] font-medium text-muted">Macro, from FRED</h3>
      <p className="mb-1 text-[12.5px] text-muted">Shaded by how each reading compares with the other economies: green favours the currency, red counts against it.</p>
      <table className="w-full text-[13.5px]">
        <caption className="sr-only">Each economy&rsquo;s interest rate, growth and jobs, and its macro score</caption>
        <thead className="text-left text-[12.5px] text-muted">
          <tr className="border-b border-line">
            <th scope="col" className="py-1.5 pr-3 font-normal">Currency</th>
            {macro.currencies[0].factors.map((f) => (
              <th key={f.id} scope="col" className="py-1.5 pr-3 text-right font-normal">{FACTOR_LABELS[f.id]}</th>
            ))}
            <th scope="col" className="py-1.5 text-right font-normal" title="−1 to +1, against the other economies">Score</th>
          </tr>
        </thead>
        <tbody>
          {macro.currencies.map((c) => (
            <tr key={c.key} className="border-b border-line">
              <td className="py-1.5 pr-3 font-medium">{c.key}</td>
              {c.factors.map((f) => (
                <td key={f.id} className={cx("num whitespace-nowrap py-1.5 pr-3 text-right", f.value === null ? "text-[12.5px] text-muted" : tint(f.score))} title={f.date ? `Latest reading: ${f.date}${f.score === null ? "" : `. Against the other economies: ${signed(f.score, 2)}`}` : undefined}>
                  {reading(f.value, units[f.id] ?? "")}
                </td>
              ))}
              <td className={cx("num py-1.5 text-right", c.score === null ? "text-muted" : c.score > 0 ? "text-profit" : c.score < 0 ? "text-loss" : undefined)}>{c.score === null ? "none" : signed(c.score, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Each pair's policy-rate gap and which side earns it. Shown beside the score, not added to it: rates are already in macro. */
function CarryTable({ data }: { data: Data }) {
  const rates = data.macro.currencies.map((c) => {
    const f = c.factors.find((x) => x.id === "rate");
    return { key: c.key, rate: f?.value ?? null, date: f?.date ?? null };
  });
  const rows = rankByCarry(carryFor(rates, data.pairs.filter((p) => p.quote && !p.base.startsWith("X")).map((p) => p.symbol))).filter((c) => c.diff !== null);
  if (!rows.length) return null;
  const pct = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(n).toFixed(2)}%`;
  return (
    <section className="mt-6 min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-[13px] font-medium text-muted">Rates and carry, from FRED</h3>
      <p className="mb-1 text-[12.5px] text-muted">The gap between the two policy rates. Holding the side named earns the gap, before your broker&rsquo;s swap terms. Not added to the score: rates are already in macro.</p>
      <table className="w-full text-[13.5px]">
        <caption className="sr-only">Each pair&rsquo;s policy rates, their gap and the side that earns it</caption>
        <thead className="text-left text-[12.5px] text-muted">
          <tr className="border-b border-line">
            <th scope="col" className="py-1.5 pr-3 font-normal">Pair</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Base rate</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Quote rate</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Gap</th>
            <th scope="col" className="py-1.5 text-right font-normal">Earns carry</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.pair} className="border-b border-line" title={c.asOf ? `Older of the two rates: ${c.asOf}` : undefined}>
              <td className="py-1.5 pr-3 font-medium">{c.pair}</td>
              <td className="num py-1.5 pr-3 text-right">{pct(c.base!)}</td>
              <td className="num py-1.5 pr-3 text-right">{pct(c.quote!)}</td>
              <td className="num py-1.5 pr-3 text-right">{signed(c.diff!, 2)} pt</td>
              <td className="py-1.5 text-right">{c.side === "none" ? <span className="text-muted">too small</span> : c.side === "long" ? "Long" : "Short"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** This user's calendar: beats and misses against forecast per currency, last 30 days. */
function SurpriseTable({ surprises }: { surprises: Data["surprises"] }) {
  const scored = surprises.filter((x) => x.score !== null);
  if (!scored.length)
    return (
      <p className="mt-4 text-[13px] text-ink-soft">
        Import or add events with actual and forecast figures on the <Link href="/news" className="underline underline-offset-2">Economic calendar</Link> to score how each currency&rsquo;s releases came in over the last 30 days.
      </p>
    );
  return (
    <section className="mt-6 min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-[13px] font-medium text-muted">Economic surprises, last 30 days, from your calendar</h3>
      <table className="w-full text-[13.5px]">
        <caption className="sr-only">How each currency&rsquo;s releases came in against forecast</caption>
        <thead className="text-left text-[12.5px] text-muted">
          <tr className="border-b border-line">
            <th scope="col" className="py-1.5 pr-3 font-normal">Currency</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Beat</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Missed</th>
            <th scope="col" className="hidden py-1.5 pr-3 font-normal md:table-cell md:w-1/2">Latest</th>
            <th scope="col" className="py-1.5 text-right font-normal" title="−1 to +1: every release beat (+1) or missed (−1), weighted by impact">Score</th>
          </tr>
        </thead>
        <tbody>
          {scored.map((c) => {
            const r = c.releases[0];
            return (
              <tr key={c.key} className="border-b border-line">
                <td className="py-1.5 pr-3 font-medium">{c.key}</td>
                <td className="num py-1.5 pr-3 text-right">{c.beats}</td>
                <td className="num py-1.5 pr-3 text-right">{c.misses}</td>
                <td className="hidden max-w-0 truncate py-1.5 pr-3 text-ink-soft md:table-cell" title={`${r.title}: ${r.actual} against ${r.forecast} forecast`}>
                  {r.title}: <span className="num">{r.actual}</span> vs <span className="num">{r.forecast}</span>, {r.result === "inline" ? "in line" : r.result === "beat" ? "beat" : "missed"}
                </td>
                <td className={cx("num py-1.5 text-right", c.score! > 0 ? "text-profit" : c.score! < 0 ? "text-loss" : undefined)}>{signed(c.score!, 2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const side = (v: boolean | null) => (v === null ? "not enough data" : v ? "above" : "below");

/** Each pair's past record in this month, and where it sits against its averages, from the provider's daily closes. */
function PricesTable({ prices }: { prices: Data["prices"] }) {
  if (!prices.pairs.length)
    return (
      <p className="mt-4 text-[13px] text-ink-soft">
        {prices.status === "reading" ? "Reading daily prices for seasonality and trend…" : (prices.notice ?? "Seasonality and trend come from daily prices, which aren't in yet.")}
      </p>
    );
  const month = MONTHS[new Date().getMonth()];
  return (
    <section className="mt-6 min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-[13px] font-medium text-muted">Seasonality and trend, from {prices.source ?? "daily prices"}</h3>
      {prices.status === "reading" && <p className="mb-1 text-[12.5px] text-muted">Still reading some pairs&hellip;</p>}
      {prices.notice && <p className="mb-1 text-[12.5px] text-muted">{prices.notice}</p>}
      {prices.source?.includes("European Central Bank") && <p className="mb-1 text-[12.5px] text-muted">Source for pairs without broker prices: European Central Bank euro reference rates, via Frankfurter. Cross rates are worked out from the euro rates. The ECB publishes them for information, not for trading at.</p>}
      <table className="w-full text-[13.5px]">
        <caption className="sr-only">Each market&rsquo;s record in {month} of past years, and its trend</caption>
        <thead className="text-left text-[12.5px] text-muted">
          <tr className="border-b border-line">
            <th scope="col" className="py-1.5 pr-3 font-normal">Market</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">{month}, years up</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-normal">Average</th>
            <th scope="col" className="hidden py-1.5 pr-3 font-normal sm:table-cell">Against its 20, 50, 200-day averages</th>
            <th scope="col" className="py-1.5 text-right font-normal">Trend</th>
          </tr>
        </thead>
        <tbody>
          {prices.pairs.map((p) => (
            <tr key={p.symbol} className="border-b border-line">
              <td className="py-1.5 pr-3">
                <span className="font-medium">{p.symbol}</span>
              </td>
              {p.seasonality ? (
                <>
                  <td className="num whitespace-nowrap py-1.5 pr-3 text-right">{p.seasonality.upYears} of {p.seasonality.years}</td>
                  <td className={cx("num whitespace-nowrap py-1.5 pr-3 text-right", p.seasonality.avgPct > 0 ? "text-profit" : p.seasonality.avgPct < 0 ? "text-loss" : undefined)}>{p.seasonality.avgPct > 0 ? "+" : p.seasonality.avgPct < 0 ? "−" : ""}{Math.abs(p.seasonality.avgPct).toFixed(2)}%</td>
                </>
              ) : (
                <td colSpan={2} className="py-1.5 pr-3 text-right text-[12.5px] text-muted">under 5 years of prices</td>
              )}
              <td className="hidden py-1.5 pr-3 text-ink-soft sm:table-cell">{(["20", "50", "200"] as const).map((n) => side(p.trend.above[n])).join(", ")}</td>
              <td className={cx("num py-1.5 text-right", p.trend.score === null ? "text-muted" : p.trend.score > 0 ? "text-profit" : p.trend.score < 0 ? "text-loss" : undefined)}>{p.trend.score === null ? "none" : signed(p.trend.score, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
