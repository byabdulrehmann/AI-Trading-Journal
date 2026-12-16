"use client";

import { useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { useApp } from "@/lib/client/app-state";
import { dateTime, money } from "@/lib/client/format";
import { useFetch } from "@/lib/client/use-fetch";
import { Badge, Button, Field, Notice, Toggle, cx, inputClass } from "@/components/ui";
import { BRAND } from "@/lib/brand";
import type { PipelineReport } from "@/lib/server/ai/trace";
import { KeyForm, Section } from "@/components/SettingsKit";
import type { AdminSlug } from "@/lib/admin-pages";

/** Administrators only: the site's FRED key, for the macro side of the Market page's scorecard. */
function FredKey() {
  const { data, reload } = useFetch<{ configured: boolean }>("/api/market/fred-key");
  return (
    <Section
      id="market-data"
      title="Market data"
      description={<>A free FRED key from the St. Louis Fed adds interest rates, growth and jobs to the Market page&rsquo;s scorecard, for every account. Get one at fred.stlouisfed.org under My Account, API Keys. It&rsquo;s stored encrypted and only ever sent to FRED.</>}
    >
      {data && (
        <div className="space-y-4" data-testid="fred-key">
          <p className="text-[13.5px] text-ink-soft">FRED key: <span className="font-medium text-ink">{data.configured ? "saved" : "not set"}</span></p>
          <KeyForm endpoint="/api/market/fred-key" saved={data.configured} label={["FRED API key", "Replace the key"]} hint={`32 letters and digits. ${BRAND} checks it with FRED before saving.`} savedMessage="FRED key saved." removeLabel="Remove the key" removedMessage="FRED key removed." reload={reload} />
        </div>
      )}
    </Section>
  );
}

interface VoiceStatus {
  service: boolean;
  available: boolean;
  admin: { reference: { uploadedAt: string } | null; approvedAt: string | null } | null;
}

const PREVIEW = "Your win rate this month is fifty two percent, and your best trades came after a written plan. Let's look at the three losses together.";

/**
 * The coach's own voice, for administrators: one recording, a preview, then approval for every account. A cloned voice
 * is a person's likeness, so the upload states consent, and only administrators hear it until it's approved.
 */
function CoachVoice() {
  const { toast } = useApp();
  const { data, reload } = useFetch<VoiceStatus>("/api/voice");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      if (done) toast({ message: done });
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };

  const upload = () =>
    run("upload", async () => {
      const form = new FormData();
      form.append("file", file!);
      form.append("consent", consent ? "yes" : "no");
      await api("/api/voice/reference", { method: "PUT", body: form });
      setFile(null);
      setConsent(false);
    }, "Recording saved. Play the preview before using it.");

  const preview = () =>
    run("preview", async () => {
      const res = await fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: PREVIEW }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "The voice service didn't answer.");
      const url = URL.createObjectURL(await res.blob());
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    });

  const ref = data?.admin?.reference;
  const approved = data?.admin?.approvedAt;
  return (
    <Section id="coach-voice" title="Coach voice" description="One recording gives the AI Coach a voice of its own when it reads replies aloud. Every account hears the same voice, and the chat says it's synthetic.">
      {data && (
        <div className="space-y-4" data-testid="coach-voice">
          {!data.service && <Notice tone="info">The voice service isn&apos;t set up on this site (VOICE_SERVICE_URL), so replies are read with each browser&apos;s own voice. A recording can still be saved now.</Notice>}
          <p className="text-[13.5px] text-ink-soft">
            {ref ? <>Recording saved {dateTime(ref.uploadedAt)}. {approved ? <>In use for every account since {dateTime(approved)}.</> : "Only administrators hear it until you approve it."}</> : "No recording yet: replies are read with each browser's own voice."}
          </p>
          {ref && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={!data.service || !!busy} onClick={() => void preview()}>{busy === "preview" ? "Making the preview" : "Play a preview"}</Button>
              {approved
                ? <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void run("approve", () => api("/api/voice/approve", { method: "POST", json: { approved: false } }), "Back to administrators only.")}>Stop using it for everyone</Button>
                : <Button size="sm" variant="primary" disabled={!!busy} onClick={() => void run("approve", () => api("/api/voice/approve", { method: "POST", json: { approved: true } }), "Every account now hears this voice.")}>Use this voice for everyone</Button>}
              <Button size="sm" variant="danger" disabled={!!busy} onClick={() => confirm("Delete the recording? Replies go back to each browser's own voice.") && void run("remove", () => api("/api/voice/reference", { method: "DELETE" }), "Recording deleted.")}>Delete the recording</Button>
            </div>
          )}
          <div className="max-w-xl space-y-2 border-t border-line pt-4">
            <h3 className="text-[14px] font-medium">{ref ? "Replace the recording" : "Add a recording"}</h3>
            <p className="text-[13px] text-muted">30 seconds to a minute of one person speaking clearly, with no music or other voices. WAV, MP3, OGG, WebM or M4A, up to 10 MB. It&apos;s only ever sent to the voice service, and it can&apos;t be downloaded again.</p>
            <label htmlFor="voice-file" className="sr-only">Recording</label>
            <input id="voice-file" type="file" accept="audio/*" className={cx(inputClass, "py-1 file:mr-3 file:border-0 file:bg-raised file:px-2 file:py-1 file:text-ink")} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <label className="flex items-start gap-2 text-[13px] text-ink-soft">
              <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>This is my own voice, or the speaker has agreed in writing to it being used as the coach&apos;s voice for everyone who uses this site.</span>
            </label>
            <Button size="sm" disabled={!file || !consent || !!busy} onClick={() => void upload()}>{busy === "upload" ? "Saving" : "Save the recording"}</Button>
          </div>
          {error && <p role="alert" className="border-l-2 border-loss bg-loss-soft px-3 py-2 text-[13px]">{error}</p>}
        </div>
      )}
    </Section>
  );
}

type CheckState = "ok" | "warn" | "down" | "off";
const CHECK_BADGE: Record<CheckState, { tone: "profit" | "warn" | "loss" | "neutral"; label: string }> = {
  ok: { tone: "profit", label: "Working" },
  warn: { tone: "warn", label: "Needs a look" },
  down: { tone: "loss", label: "Not working" },
  off: { tone: "neutral", label: "Not set up" },
};

/** Administrators only: whether each part of the site works, and whether the scheduled check that emails them is running. */
function SystemStatus() {
  const { data, error, loading, reload } = useFetch<{ checks: { id: string; label: string; state: CheckState; detail: string; at?: string | null }[]; lastScheduledRun: string | null; scheduledLate: boolean; scheduled: boolean }>("/api/admin/status");
  const late = data?.scheduledLate;
  return (
    <Section
      id="status"
      title="System status"
      description="Each part of the site, checked now. The scheduled check refreshes the market data and emails every administrator when a part stops or starts working again."
    >
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (
        <>
          <ul className={cx("divide-y divide-line", loading && "opacity-60")} data-testid="system-status">
            {data.checks.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-ink">{c.label}</p>
                  <p className="text-[13px] text-ink-soft">{c.detail}{c.at && <span className="num text-muted"> · Last data {dateTime(c.at)}</span>}</p>
                </div>
                <span className="shrink-0"><Badge tone={CHECK_BADGE[c.state].tone}>{CHECK_BADGE[c.state].label}</Badge></span>
              </li>
            ))}
          </ul>
          {!data.scheduled ? (
            <Notice tone="info">{"The scheduled check runs only in production, so nothing here emails you. Whether the whole site is up is watched by the uptime service (docs/DEPLOY.md)."}</Notice>
          ) : !data.lastScheduledRun ? (
            <Notice tone="warn">{"The scheduled check hasn't run yet."}</Notice>
          ) : (
            <p className={cx("num text-[13px]", late ? "text-loss" : "text-muted")}>
              Scheduled check last ran {dateTime(data.lastScheduledRun)}.{late && " That\u2019s over an hour ago: check the app\u2019s log for [status] errors."}
            </p>
          )}
          <div><Button size="sm" variant="ghost" onClick={reload}>Check again</Button></div>
        </>
      )}
    </Section>
  );
}

interface CostRow { requests: number; inputTokens: number; outputTokens: number; costUsd: number; unpriced: number }
const usd = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : money(n));
const tokens = (n: number) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
const REPLY_SOURCE: Record<string, string> = { anthropic: "Anthropic (shared or own key)", gemini: "Gemini (own free key)", groq: "Groq (own free key)", browser: "In-browser model", kestrel: `Answered by ${BRAND} itself` };

/** The monthly budget for the shared key: administrators are emailed at 80% and 100% of it. Nothing is stopped. */
function AiBudget({ budget, spent, reload }: { budget: number | null; spent: number; reload: () => void }) {
  const { toast } = useApp();
  const [value, setValue] = useState(budget ? String(budget) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (budgetUsd: number | null) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/admin/ai-cost", { method: "PUT", json: { budgetUsd } });
      if (budgetUsd === null) setValue("");
      toast({ message: budgetUsd === null ? "Budget removed." : "Budget saved.", tone: "success" });
      reload();
    } catch (err) {
      setError(fieldErrors(err).budgetUsd ?? (err instanceof Error ? err.message : "Couldn't save the budget."));
    } finally {
      setBusy(false);
    }
  };
  const used = budget ? spent / budget : 0;
  return (
    <div className="space-y-2">
      <p className="text-[13.5px] font-medium text-ink">{"Monthly budget for the site's key"}</p>
      <p className="text-[13px] text-ink-soft">{"Administrators are emailed at 80%. At 100% the site's key pauses for everyone on it, administrators included, until next month or until you raise the budget. Accounts with their own key, and the free providers, keep working."}</p>
      {budget && (
        <div>
          <p className={cx("num text-[13px]", used >= 1 ? "text-loss" : used >= 0.8 ? "text-warn" : "text-ink-soft")}>
            {usd(spent)} of a {money(budget)} monthly budget ({Math.round(used * 100)}%){used >= 1 ? ": the site's key is paused" : ""}
          </p>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Budget used this month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(used * 100))}>
            <div className={cx("h-full rounded-full", used >= 1 ? "bg-loss" : used >= 0.8 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, used * 100)}%` }} />
          </div>
        </div>
      )}
      <form onSubmit={(e) => (e.preventDefault(), void save(Number(value)))} className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_auto_auto] sm:items-end">
        <Field label="Monthly budget (US$)" error={error ?? undefined}>
          {(p) => <input {...p} type="number" inputMode="decimal" min="0.01" step="0.01" className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} required />}
        </Field>
        <Button type="submit" disabled={busy}>Save budget</Button>
        {budget && <Button type="button" variant="ghost" disabled={busy} onClick={() => save(null)}>Remove</Button>}
      </form>
    </div>
  );
}

/** How many AI Coach messages each account may send on the shared key or the free models. Their own key: no limit. */
function AiLimits({ limits, reload }: { limits: { perMinute: number; perDay: number }; reload: () => void }) {
  const { toast } = useApp();
  const [values, setValues] = useState({ perMinute: String(limits.perMinute), perDay: String(limits.perDay) });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      await api("/api/admin/ai-limits", { method: "PUT", json: { perMinute: Number(values.perMinute), perDay: Number(values.perDay) } });
      toast({ message: "Message limits saved.", tone: "success" });
      reload();
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(Object.keys(fields).length ? fields : { perDay: err instanceof Error ? err.message : "Couldn't save the limits." });
    } finally {
      setBusy(false);
    }
  };
  const field = (name: "perMinute" | "perDay", label: string, max: number) => (
    <Field label={label} error={errors[name]}>
      {(p) => <input {...p} type="number" inputMode="numeric" min="1" max={max} step="1" className={inputClass} value={values[name]} onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))} required />}
    </Field>
  );
  return (
    <form onSubmit={(e) => (e.preventDefault(), void save())} className="space-y-2" data-testid="ai-limits">
      <p className="text-[13.5px] font-medium text-ink">Coach messages per account</p>
      <p className="text-[13px] text-ink-soft">For accounts on the shared key or the free models. An account using its own key has no limit. A new limit applies from the next message.</p>
      {/* Top-aligned, with the button dropped by a label's height: an error under one field mustn't shift the other. */}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,9rem)_minmax(0,9rem)_auto] sm:items-start">
        {field("perMinute", "Per minute", 1000)}
        {field("perDay", "Per day", 100000)}
        <div className="grid sm:block sm:pt-6"><Button type="submit" disabled={busy}>Save limits</Button></div>
      </div>
    </form>
  );
}

/** Administrators only: what the shared Anthropic key costs, and who and what drives it. */
function AiCost() {
  const { data, error, reload } = useFetch<{ thisMonth: CostRow; lastMonth: CostRow; days: ({ day: string } & CostRow)[]; users: ({ userId: number | null; email: string | null } & CostRow)[]; models: ({ model: string } & CostRow)[]; replies: { provider: string; count: number }[]; budgetUsd: number | null; limits: { perMinute: number; perDay: number }; sharedKey: boolean }>("/api/admin/ai-cost");
  const peak = Math.max(0, ...(data?.days.map((d) => d.costUsd) ?? []));
  const table = "w-full text-[13px] [&_td]:py-1.5 [&_th]:pb-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted [&_td:not(:first-child)]:text-right [&_th:not(:first-child)]:text-right";
  return (
    <Section
      id="ai-cost"
      title="AI cost"
      description="What the shared Anthropic key costs, estimated from Anthropic's list prices. Your Anthropic console bill is the exact figure. Users' own keys, free keys and the in-browser model cost the site nothing."
    >
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (
        <div className="space-y-5" data-testid="ai-cost">
          {!data.sharedKey && <Notice tone="info">{"No shared key: ANTHROPIC_API_KEY isn't set, so the site pays for no AI use."}</Notice>}
          <div className="grid grid-cols-2 gap-3">
            {([["This month so far", data.thisMonth], ["Last month", data.lastMonth]] as const).map(([label, r]) => (
              <div key={label} className="rounded-lg border border-line p-3">
                <p className="text-[12.5px] text-muted">{label}</p>
                <p className="num text-[20px] font-semibold text-ink">{usd(r.costUsd)}</p>
                <p className="num text-[12.5px] text-ink-soft">{r.requests.toLocaleString("en-US")} requests · {tokens(r.inputTokens)} in · {tokens(r.outputTokens)} out</p>
              </div>
            ))}
          </div>
          <AiBudget budget={data.budgetUsd} spent={data.thisMonth.costUsd} reload={reload} />
          <AiLimits key={`${data.limits.perMinute}/${data.limits.perDay}`} limits={data.limits} reload={reload} />
          {data.thisMonth.unpriced + data.lastMonth.unpriced > 0 && <Notice tone="warn">{"Some requests used a model with no known price and aren't in these totals. Add it to the price list in src/lib/server/ai/usage.ts."}</Notice>}

          {data.days.length > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink">Last 30 days</p>
              <ol className="flex h-16 items-end gap-0.5" aria-label="Estimated cost per day, last 30 days">
                {data.days.map((d) => (
                  <li key={d.day} className="flex-1" title={`${d.day}: ${usd(d.costUsd)}, ${d.requests} requests`}>
                    <span className="sr-only">{d.day}: {usd(d.costUsd)}, {d.requests} requests</span>
                    <div className="rounded-t-sm bg-accent" style={{ height: `${peak ? Math.max(4, (d.costUsd / peak) * 64) : 4}px` }} aria-hidden />
                  </li>
                ))}
              </ol>
              <p className="num mt-1 flex justify-between text-[12px] text-muted"><span>{data.days[0].day}</span><span>{data.days.at(-1)!.day}</span></p>
            </div>
          )}

          {data.users.length > 0 && (
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">By account, this month</caption>
              <thead><tr><th>Account</th><th>Requests</th><th>Tokens out</th><th>Cost</th></tr></thead>
              <tbody className="num">
                {data.users.map((u) => (
                  <tr key={u.userId ?? "deleted"} className="border-t border-line">
                    <td className="max-w-0 truncate text-ink">{u.email ?? <span className="text-muted">Deleted account</span>}</td>
                    <td>{u.requests}</td><td>{tokens(u.outputTokens)}</td><td>{usd(u.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {data.models.length > 0 && (
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">By model, this month</caption>
              <thead><tr><th>Model</th><th>Requests</th><th>Tokens out</th><th>Cost</th></tr></thead>
              <tbody className="num">
                {data.models.map((m) => (
                  <tr key={m.model} className="border-t border-line">
                    <td className="text-ink">{m.model}</td><td>{m.requests}</td><td>{tokens(m.outputTokens)}</td><td>{m.unpriced ? "No price" : usd(m.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div>
            <p className="mb-1 text-[13px] font-medium text-ink">Coach replies this month, by where they came from</p>
            {data.replies.length === 0 ? (
              <p className="text-[13px] text-muted">No replies yet this month.</p>
            ) : (
              <ul className="space-y-0.5 text-[13px] text-ink-soft">
                {data.replies.map((r) => <li key={r.provider} className="flex justify-between"><span>{REPLY_SOURCE[r.provider] ?? r.provider}</span><span className="num">{r.count.toLocaleString("en-US")}</span></li>)}
              </ul>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

interface ErrorGroup { id: number; route: string; kind: string; name: string; message: string; lastDigest: string | null; count: number; firstSeen: string; lastSeen: string; resolvedAt: string | null }

/** Administrators only: server errors grouped by kind. New ones are emailed by the scheduled check. */
function ServerErrors() {
  const { toast } = useApp();
  const { data, error, reload } = useFetch<{ open: ErrorGroup[]; resolved: ErrorGroup[] }>("/api/admin/errors");
  const [busy, setBusy] = useState<number | null>(null);
  const resolve = async (id: number) => {
    setBusy(id);
    try {
      await api(`/api/admin/errors/${id}`, { method: "PATCH" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't mark it fixed.", tone: "error" });
    } finally {
      setBusy(null);
    }
  };
  const row = (g: ErrorGroup, open: boolean) => (
    <li key={g.id} className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-ink">
            {g.kind === "browser" && <><Badge tone="info">Browser</Badge>{" "}</>}
            {g.name} <span className="font-normal text-ink-soft">on</span> <span className="num break-all">{g.route}</span>
          </p>
          <p className="mt-0.5 break-words font-mono text-[12.5px] text-ink-soft">{g.message || "No message"}</p>
          <p className="num mt-1 text-[12.5px] text-muted">
            {g.count.toLocaleString("en-US")} time{g.count === 1 ? "" : "s"} · First {dateTime(g.firstSeen)} · Last {dateTime(g.lastSeen)}
            {g.lastDigest && <> · Log digest {g.lastDigest}</>}
            {!open && g.resolvedAt && <> · Marked fixed {dateTime(g.resolvedAt)}</>}
          </p>
        </div>
        {open && <span className="shrink-0"><Button size="sm" variant="ghost" disabled={busy === g.id} onClick={() => resolve(g.id)}>Mark fixed</Button></span>}
      </div>
    </li>
  );
  return (
    <Section
      id="errors"
      title="Errors"
      description="Errors on the server and in signed-in users' browsers, grouped by kind. The scheduled check emails every administrator about new ones and ones that keep growing. Mark one fixed once you've shipped the fix: if it happens again it comes back as new. For a server error, search the server log for its digest to see each occurrence."
    >
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (
        <div data-testid="server-errors">
          {data.open.length === 0 ? <p className="text-[13.5px] text-ink-soft">No open errors.</p> : <ul className="divide-y divide-line">{data.open.map((g) => row(g, true))}</ul>}
          {data.resolved.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-[13px] text-ink-soft">Recently marked fixed ({data.resolved.length})</summary>
              <ul className="divide-y divide-line">{data.resolved.map((g) => row(g, false))}</ul>
            </details>
          )}
        </div>
      )}
    </Section>
  );
}

interface AdminUser {
  id: number;
  email: string;
  name: string;
  createdAt: string;
  emailVerified: boolean;
  suspendedAt: string | null;
  isAdmin: boolean;
  lastSignInAt: string | null;
  trades: number;
  coachMessages: number;
}

/** Administrators only: every account, how much it's used, and what an admin may do to it. Never journal contents. */
interface AdminEvent { id: number; at: string; by: string | null; action: string; target: string | null; detail: { budgetUsd?: number | null; perMinute?: number; perDay?: number } }

/** Administrators only: who changed how the site runs, newest first. Read-only: the record can't be edited here. */
function AdminActivity() {
  const { data, error } = useFetch<{ events: AdminEvent[]; more: boolean }>("/api/admin/audit");
  const [older, setOlder] = useState<{ events: AdminEvent[]; more: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const events = [...(data?.events ?? []), ...(older?.events ?? [])];
  const more = older ? older.more : !!data?.more;
  const loadOlder = async () => {
    setBusy(true);
    setLoadError(null);
    try {
      const page = await api<{ events: AdminEvent[]; more: boolean }>(`/api/admin/audit?before=${events[events.length - 1].id}`);
      setOlder({ events: [...(older?.events ?? []), ...page.events], more: page.more });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load older entries.");
    } finally {
      setBusy(false);
    }
  };
  const budget = (e: AdminEvent) =>
    "budgetUsd" in e.detail ? (e.detail.budgetUsd ? `: ${money(e.detail.budgetUsd)} a month` : ": removed")
    : e.detail.perDay ? `: ${e.detail.perMinute} a minute, ${e.detail.perDay.toLocaleString("en-US")} a day`
    : "";
  return (
    <Section
      id="admin-activity"
      title="Admin activity"
      description="Every change an administrator made to how the site runs: accounts, sign-ups, shared keys, the AI budget, errors and the coach voice. It's read-only, and what people do in their own journals isn't shown."
    >
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (
        <div data-testid="admin-activity">
          {events.length === 0 ? (
            <p className="text-[13.5px] text-ink-soft">No administrator changes yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {events.map((e) => (
                <li key={e.id} className="py-2.5">
                  <p className="text-[14px] text-ink">
                    {e.action}
                    {budget(e)}
                    {e.target !== null || e.action.includes("account") || e.action.includes("suspension") || e.action.includes("reset") ? <> <span className="text-ink-soft">for</span> <span className="break-all">{e.target ?? "a deleted account"}</span></> : null}
                  </p>
                  <p className="num mt-0.5 text-[12.5px] text-muted">
                    {dateTime(e.at)} · <span className="break-all">{e.by ?? "A deleted administrator"}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
          {loadError && <p className="mt-2 text-[13.5px] text-loss">{loadError}</p>}
          {more && <div className="mt-3"><Button size="sm" variant="ghost" disabled={busy} onClick={loadOlder}>{busy ? "Loading" : "Show older"}</Button></div>}
        </div>
      )}
    </Section>
  );
}

function Users() {
  const { toast, user: me } = useApp();
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useFetch<{ users: AdminUser[]; total: number }>(`/api/admin/users?q=${encodeURIComponent(query)}&offset=${offset}`);
  const PAGE = 50;

  const act = async (u: AdminUser, action: "suspend" | "unsuspend" | "send-reset", done: string) => {
    try {
      await api(`/api/admin/users/${u.id}`, { method: "PATCH", json: { action } });
      toast({ message: done, tone: "success" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't do that.", tone: "error" });
    }
  };
  const remove = async (u: AdminUser) => {
    const confirmText = prompt(`Delete ${u.email} and everything in it: trades, notes, files, Coach history. This can't be undone.\n\nType the email to confirm.`);
    if (confirmText === null) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: "DELETE", json: { confirm: confirmText } });
      toast({ message: `${u.email} was deleted.`, tone: "success" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't delete it.", tone: "error" });
    }
  };

  return (
    <Section id="users" title="Users" description="Every account and how much it's used. You can't see anyone's journal. Each action here is recorded in the audit log under your name.">
      <input
        type="search"
        aria-label="Search accounts by email or name"
        placeholder="Search by email or name"
        className={cx(inputClass, "max-w-sm")}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOffset(0); }}
      />
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (data.users.length ? (
        <ul className={cx("divide-y divide-line", loading && "opacity-60")} data-testid="admin-users">
          {data.users.map((u) => {
            const self = u.id === me?.id;
            const locked = self || u.isAdmin;
            return (
              <li key={u.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium break-all text-ink">
                    {u.email}{u.name && <span className="font-normal text-ink-soft"> · {u.name}</span>}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1.5">
                    {u.isAdmin && <Badge tone="accent">Admin</Badge>}
                    {u.suspendedAt && <Badge tone="loss">Suspended</Badge>}
                    {!u.emailVerified && <Badge tone="warn">Email not confirmed</Badge>}
                  </p>
                  <p className="num mt-1 text-[12.5px] text-muted">
                    Joined {dateTime(u.createdAt)} · Last sign-in {u.lastSignInAt ? dateTime(u.lastSignInAt) : "over 90 days ago"} · {u.trades} trades · {u.coachMessages} Coach messages
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" aria-label={`Email ${u.email} a password-reset link`} onClick={() => void act(u, "send-reset", `Reset link sent to ${u.email}.`)}>Send reset link</Button>
                  {!locked && (u.suspendedAt
                    ? <Button size="sm" variant="ghost" aria-label={`Lift the suspension of ${u.email}`} onClick={() => void act(u, "unsuspend", `${u.email} can sign in again.`)}>Unsuspend</Button>
                    : <Button size="sm" variant="ghost" aria-label={`Suspend ${u.email}`} onClick={() => confirm(`Suspend ${u.email}? They're signed out everywhere and can't sign in until you lift it. Nothing is deleted.`) && void act(u, "suspend", `${u.email} is suspended.`)}>Suspend</Button>)}
                  {!locked && <Button size="sm" variant="ghost" aria-label={`Delete ${u.email}`} onClick={() => void remove(u)}>Delete</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[13.5px] text-muted">{query ? "No accounts match." : "No accounts yet."}</p>
      ))}
      {data && data.total > PAGE && (
        <div className="flex items-center gap-3 text-[13px] text-ink-soft">
          <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
          <span className="num">{offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
          <Button size="sm" variant="ghost" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
        </div>
      )}
    </Section>
  );
}

function Signups() {
  const { toast } = useApp();
  const { data, reload } = useFetch<{ open: boolean }>("/api/signups");
  const set = async (open: boolean) => {
    try {
      await api("/api/signups", { method: "PUT", json: { open } });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't change it.", tone: "error" });
    }
  };
  return (
    <Section id="signups" title="New accounts" description="Each account is a separate private journal.">
      {data && <Toggle label="Allow new accounts" checked={data.open} onChange={(v) => void set(v)} description="When off, the sign-up page says new accounts aren't open. Existing accounts keep working." />}
    </Section>
  );
}

/** Requests from the marketing site's form. Administrators only: they belong to the site, not a journal. */
function EarlyAccess() {
  const { toast } = useApp();
  const { data, error, reload } = useFetch<{ requests: EarlyAccessRequest[] }>("/api/early-access");
  const remove = async (r: EarlyAccessRequest) => {
    if (!confirm(`Delete the request from ${r.name}? This can't be undone.`)) return;
    try {
      await api(`/api/early-access/${r.id}`, { method: "DELETE" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't delete it.", tone: "error" });
    }
  };
  return (
    <Section id="early-access" title="Early access requests" description="Sent from the website's early-access form (/contact). They are stored here only: nothing is emailed, and no account is created. Each request is deleted after 90 days.">
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (data.requests.length ? (
        <ul className="divide-y divide-line" data-testid="early-access-requests">
          {data.requests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-[14px] font-medium text-ink">{r.name} <span className="font-normal text-ink-soft">{r.email}</span></p>
                {r.trades && <p className="text-[13.5px] text-ink-soft">Trades: {r.trades}</p>}
                {r.message && <p className="mt-1 text-[13.5px] whitespace-pre-wrap text-ink-soft">{r.message}</p>}
                <p className="num mt-1 text-[12.5px] text-muted">{dateTime(r.createdAt)}</p>
              </div>
              <Button size="sm" variant="ghost" aria-label={`Delete the request from ${r.name}`} onClick={() => void remove(r)}>Delete</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13.5px] text-muted">No requests yet.</p>
      ))}
    </Section>
  );
}

/** Whether accounts without a key of their own may use the site's Anthropic key. */
const STAGES: Record<string, string> = { guard: "Input guard", retrieve: "Search", cache: "Cache lookup", first_token: "First token", total: "Whole request" };
const OUTCOMES: Record<string, string> = {
  answered: "Answered", repaired: "Rewritten to follow the rules", replaced: "Held back (safe message)", cached: "From the cache",
  blocked: "Blocked (prompt injection)", refused: "Refused (out of scope)", failed: "Failed", stopped: "Stopped", browser: "In-browser model",
};

/** What the coach pipeline did, from its traces: where time and tokens go, so the costliest part gets fixed first. */
function AiPipeline() {
  const { toast } = useApp();
  const { data, error, reload } = useFetch<PipelineReport>("/api/admin/ai-pipeline");
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState<{ id: number; text: string } | null>(null);
  const table = "w-full text-[13px] [&_td]:py-1.5 [&_th]:pb-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted [&_td:not(:first-child)]:text-right [&_th:not(:first-child)]:text-right";
  const setSamples = async (on: boolean) => {
    setBusy(true);
    try {
      await api("/api/admin/ai-pipeline", { method: "PUT", json: { promptSamples: on } });
      toast({ message: on ? "Prompt samples are on for 7-day keeping." : "Prompt samples are off.", tone: "success" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't change it.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const read = async (id: number) => {
    try {
      setSample({ id, text: (await api<{ sample: string }>(`/api/admin/ai-pipeline?sample=${id}`)).sample });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't load it.", tone: "error" });
    }
  };
  const parts = data?.promptParts;
  const partsTotal = parts ? parts.base + parts.records + parts.history : 0;
  const lookups = data ? data.cache.hits + data.cache.misses : 0;
  return (
    <Section
      id="ai-pipeline"
      title="AI pipeline"
      description="Every coach request over the last 30 days, from its trace: timings, tokens, cost and what each stage decided. Traces hold sizes and counts, never conversation text."
    >
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && data.requests === 0 && <p className="text-[13.5px] text-muted">No coach requests in the last 30 days.</p>}
      {data && data.requests > 0 && (
        <div className="space-y-5" data-testid="ai-pipeline">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([
              ["Requests", data.requests.toLocaleString("en-US"), `${data.retries} retries · ${data.fallbacks} answered by a fallback`],
              ["Cache", lookups ? `${Math.round((data.cache.hits / lookups) * 100)}% hits` : "No lookups", `${data.cache.hits} reused · ${usd(data.cache.savedUsd)} saved`],
              ["Stopped by checks", String(data.outcomes.filter((o) => ["blocked", "refused", "replaced"].includes(o.outcome)).reduce((n, o) => n + o.count, 0)), "blocked, refused or held back"],
              ["Rewritten", String(data.outcomes.find((o) => o.outcome === "repaired")?.count ?? 0), "replies fixed after breaking a rule"],
            ] as const).map(([label, value, note]) => (
              <div key={label} className="rounded-lg border border-line p-3">
                <p className="text-[12.5px] text-muted">{label}</p>
                <p className="num text-[20px] font-semibold text-ink">{value}</p>
                <p className="num text-[12.5px] text-ink-soft">{note}</p>
              </div>
            ))}
          </div>

          {parts && partsTotal > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink">Where each prompt&apos;s size goes, on average</p>
              <div className="flex h-3 overflow-hidden rounded-full bg-line" aria-hidden>
                <div className="bg-accent" style={{ width: `${(parts.base / partsTotal) * 100}%` }} />
                <div className="bg-ink-soft" style={{ width: `${(parts.records / partsTotal) * 100}%` }} />
                <div className="bg-muted" style={{ width: `${(parts.history / partsTotal) * 100}%` }} />
              </div>
              <p className="num mt-1.5 text-[12.5px] text-ink-soft">
                Trader record {Math.round((parts.base / partsTotal) * 100)}% ({tokens(parts.base)} chars) · Records found {Math.round((parts.records / partsTotal) * 100)}% ({tokens(parts.records)}) · Conversation {Math.round((parts.history / partsTotal) * 100)}% ({tokens(parts.history)})
              </p>
            </div>
          )}

          <div className="grid gap-5 lg:grid-cols-2">
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">Time per stage</caption>
              <thead><tr><th>Stage</th><th>Median</th><th>95th percentile</th></tr></thead>
              <tbody className="num">
                {data.latency.map((l) => (
                  <tr key={l.stage} className="border-t border-line"><td className="text-ink">{STAGES[l.stage] ?? l.stage}</td><td>{l.p50 === null ? "–" : `${l.p50} ms`}</td><td>{l.p95 === null ? "–" : `${l.p95} ms`}</td></tr>
                ))}
              </tbody>
            </table>
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">Outcomes</caption>
              <thead><tr><th>Outcome</th><th>Requests</th></tr></thead>
              <tbody className="num">
                {data.outcomes.map((o) => (
                  <tr key={o.outcome} className="border-t border-line"><td className="text-ink">{OUTCOMES[o.outcome] ?? o.outcome}</td><td>{o.count}</td></tr>
                ))}
              </tbody>
            </table>
          </div>

          <table className={table}>
            <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">By prompt version</caption>
            <thead><tr><th>Version</th><th>Requests</th><th>Average tokens in</th><th>Cost</th></tr></thead>
            <tbody className="num">
              {data.byVersion.map((v) => (
                <tr key={v.promptVersion} className="border-t border-line"><td className="text-ink">{v.promptVersion}</td><td>{v.requests}</td><td>{v.avgInputTokens === null ? "–" : tokens(v.avgInputTokens)}</td><td>{usd(v.costUsd)}</td></tr>
              ))}
            </tbody>
          </table>

          {data.costliest.length > 0 && (
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">Costliest requests: fix these first</caption>
              <thead><tr><th>When</th><th>Model</th><th>Tokens in</th><th>Tokens out</th><th>Records</th><th>Conversation</th><th>Cost</th><th><span className="sr-only">Prompt</span></th></tr></thead>
              <tbody className="num">
                {data.costliest.map((c) => (
                  <tr key={c.id} className="border-t border-line">
                    <td className="text-ink">{dateTime(c.createdAt)}</td><td>{c.model ?? "–"}</td><td>{c.inputTokens === null ? "–" : tokens(c.inputTokens)}</td>
                    <td>{c.outputTokens === null ? "–" : tokens(c.outputTokens)}</td><td>{tokens(c.recordsChars)}</td><td>{tokens(c.historyChars)}</td><td>{usd(c.costUsd)}</td>
                    <td>{c.hasSample ? <Button variant="ghost" onClick={() => void read(c.id)}>Read prompt</Button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {data.flags.length > 0 && (
            <table className={table}>
              <caption className="pb-1.5 text-left text-[13px] font-medium text-ink">Guard and output rules that fired</caption>
              <thead><tr><th>Rule</th><th>Times</th></tr></thead>
              <tbody className="num">
                {data.flags.slice(0, 15).map((f) => (
                  <tr key={f.flag} className="border-t border-line"><td className="text-ink">{f.flag}</td><td>{f.count}</td></tr>
                ))}
              </tbody>
            </table>
          )}

          {sample && (
            <div className="rounded-lg border border-line p-3">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-[13px] font-medium text-ink">Prompt of request {sample.id} (personal data masked)</p>
                <Button variant="ghost" onClick={() => setSample(null)}>Close</Button>
              </div>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-[12px] text-ink-soft">{sample.text}</pre>
            </div>
          )}
        </div>
      )}
      {data && (
        <div className="mt-5">
          <Toggle
            label="Keep prompt samples"
            checked={data.samplesOn}
            disabled={busy}
            onChange={(on) => void setSamples(on)}
            description="Keeps each request's prompt, with personal data masked, for 7 days, so you can read what a costly request sent. Off by default."
          />
        </div>
      )}
    </Section>
  );
}

function ShareKey() {
  const { toast } = useApp();
  const { data, reload } = useFetch<{ ownerSharing: boolean; ownerHasKey: boolean }>("/api/jarvis/key");
  const [busy, setBusy] = useState(false);
  const set = async (share: boolean) => {
    setBusy(true);
    try {
      await api("/api/jarvis/key", { method: "PATCH", json: { share } });
      toast({ message: share ? "The site's key is shared." : "The site's key is no longer shared.", tone: "success" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't change it.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section id="share-key" title="Sharing the site's key" description="The site's key is ANTHROPIC_API_KEY on the server. Administrators always use it.">
      {data && (
        <div data-testid="share-key">
          <Toggle
            label="Share the site's key with accounts that have none"
            checked={data.ownerSharing}
            disabled={busy}
            onChange={(share) => void set(share)}
            description={data.ownerHasKey ? "Shared, each account is held to the message limits above." : "ANTHROPIC_API_KEY isn't set on the server, so there's nothing to share yet."}
          />
        </div>
      )}
    </Section>
  );
}

interface EarlyAccessRequest {
  id: number;
  name: string;
  email: string;
  trades: string;
  message: string;
  createdAt: string;
}

/** The tools on each admin page. */
const VIEWS: Record<AdminSlug, () => React.ReactNode> = {
  status: () => <SystemStatus />,
  "ai-cost": () => (<><AiCost /><AiPipeline /><ShareKey /></>),
  errors: () => <ServerErrors />,
  users: () => <Users />,
  activity: () => <AdminActivity />,
  signups: () => <Signups />,
  "market-data": () => <FredKey />,
  "coach-voice": () => <CoachVoice />,
  "early-access": () => <EarlyAccess />,
};

export function AdminView({ slug }: { slug: AdminSlug }) {
  return VIEWS[slug]();
}
