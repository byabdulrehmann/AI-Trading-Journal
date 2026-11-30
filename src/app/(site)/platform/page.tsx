import type { Metadata } from "next";
import { CtaBand, PageHead } from "@/components/site/PageBlocks";
import { Shot } from "@/components/site/parts";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = {
  title: "Platform",
  description: `How ${BRAND} fits a trader's day: MT5 sync through a read-only connector, a journal and analytics built on your own record, and what it is built with.`,
  alternates: { canonical: "/platform" },
};

const DAY = [
  ["Before the session", "Write the day's plan in the daily journal: bias, levels, what would make you stop.", "day"],
  ["During the session", `Trade in MT5 as usual. ${BRAND} syncs the account on the interval you set; manual trades can be logged in seconds.`, "journal"],
  ["After the session", "Every closed trade lands on its day with fills, costs and R. Add notes, screenshots, tags and whether you followed the plan.", "drawer"],
  ["At the weekend", "Reports, patterns and the calendar show what worked. Practice on past bars, then plan the next week.", "reportsOverview"],
] as const;

const STACK = [
  ["Application", "A Next.js and React web app that opens in your browser."],
  ["Database", "Postgres, backed up continuously by the database host with point-in-time restore."],
  ["MT5 connector", "An Expert Advisor you run in your own MetaTrader 5. It sends closed deals, positions and balance over HTTPS with a token you can revoke, and it contains no trading calls."],
  ["Credentials", "No MT5 password is ever asked for or stored. Connector tokens are kept only as hashes, and keys you save, such as an AI key, are encrypted with AES-256-GCM."],
  ["Calculations", "Every figure is worked out from your closed trades, with documented conventions for costs, partial exits and missing stops."],
  ["AI, optional", "The AI Coach uses a model provider you connect yourself, and sends only what your privacy settings allow."],
];

export default function PlatformPage() {
  return (
    <>
      <PageHead title="One record of your trading." lede={`${BRAND} brings your MT5 history, imports and manual trades into one journal, works out honest figures from it, and helps you review and plan. It never places a trade.`} />

      <section id="day" className="s-section pt-0" aria-labelledby="day-h">
        <div className="s-wrap">
          <h2 id="day-h" className="s-display s-h2 max-w-[18ch]" data-reveal="words">How it fits a trading day.</h2>
          <ol className="mt-14 flex flex-col gap-20">
            {DAY.map(([title, body, shot], i) => (
              <li key={title} className={`s-rise grid items-center gap-10 lg:grid-cols-2 ${i % 2 ? "lg:[&>*:first-child]:order-2" : ""}`}>
                <div>
                  <h3 className="s-display s-h3">{title}</h3>
                  <p className="s-body mt-4 text-[16.5px]">{body}</p>
                </div>
                <Shot name={shot} />
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="mt5" data-tone="dark" className="s-section" aria-labelledby="mt5-h">
        <div className="s-wrap grid gap-12 lg:grid-cols-2">
          <div>
            <h2 id="mt5-h" className="s-display s-h2" data-reveal="words">MT5, read-only.</h2>
            <p className="s-lede mt-6">A small connector runs in your own MetaTrader 5 and sends {BRAND} what the account holds. It has no code that can trade, and it never asks for or sends any MT5 password.</p>
          </div>
          <ol className="s-rise flex flex-col gap-6">
            {[
              [`Make a token in ${BRAND}`, "Under Accounts, make a connector token and download the connector."],
              ["Add the connector to MT5", "Allow the journal's address for web requests, then drag the connector onto any chart and paste the token."],
              ["History and positions arrive", "Closed deals become trades; open positions, balance, equity and floating P&L are reported every minute while MT5 runs."],
              ["Revoke any time", "Revoking the token stops the connector at its next report. Your journal stays."],
            ].map(([t, b], i) => (
              <li key={t} className="grid grid-cols-[auto_1fr] gap-5 border-t border-[var(--s-line)] pt-6">
                <span className="s-data text-[13px] text-[var(--s-muted)]">{String(i + 1).padStart(2, "0")}</span>
                <div>
                  <h3 className="text-[18px] font-semibold text-[var(--s-ink)]">{t}</h3>
                  <p className="s-body mt-1.5 text-[15.5px]">{b}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="private" className="s-section border-t border-[var(--s-line)]" aria-labelledby="private-h">
        <div className="s-wrap grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <h2 id="private-h" className="s-display s-h2" data-reveal="words">Private and local.</h2>
          <div className="s-rise grid gap-8 sm:grid-cols-2">
            {[
              ["Private to your account", "Every record is tied to your account and checked on every request, so no other user can read or change it."],
              ["Keys kept encrypted", "AI provider keys you add are encrypted before they are stored, and never sent back to the browser."],
              ["Yours to take", "Export everything as JSON or your trades as CSV, whenever you like."],
            ].map(([t, b]) => (
              <div key={t}>
                <h3 className="text-[18px] font-semibold text-[var(--s-ink)]">{t}</h3>
                <p className="s-body mt-2 text-[15.5px]">{b}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="technology" data-tone="mist" className="s-section" aria-labelledby="tech-h">
        <div className="s-wrap">
          <h2 id="tech-h" className="s-display s-h2 max-w-[16ch]" data-reveal="words">What it is built with.</h2>
          <dl className="s-rise mt-14 grid gap-px overflow-hidden rounded-[var(--s-radius-lg)] border border-[var(--s-line)] bg-[var(--s-line)] md:grid-cols-2 lg:grid-cols-3">
            {STACK.map(([k, v]) => (
              <div key={k} className="bg-[var(--s-canvas)] p-7">
                <dt className="text-[17px] font-semibold text-[var(--s-ink)]">{k}</dt>
                <dd className="s-body mt-2 text-[15px]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <CtaBand />
    </>
  );
}
