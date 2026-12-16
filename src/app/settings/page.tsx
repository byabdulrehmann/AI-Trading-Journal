"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { useApp } from "@/lib/client/app-state";
import { SESSION_LABELS, dateTime, money } from "@/lib/client/format";
import { useFetch } from "@/lib/client/use-fetch";
import { COACHING_STYLES, type ActivityEvent, type SHARING_LEVELS } from "@/lib/domain/types";
import { OP_LABELS, RULE_FIELDS, type RuleCondition, type RuleField } from "@/lib/domain/autotag";
import { Badge, Button, Field, Notice, PageHeader, Segmented, Spinner, Toggle, cx, inputClass } from "@/components/ui";
import { RecoveryCode } from "@/components/AuthFrame";
import { BRAND } from "@/lib/brand";

const SHARING: { value: (typeof SHARING_LEVELS)[number]; label: string; detail: string }[] = [
  { value: "metrics", label: "Metrics only", detail: "Totals, win rate, R statistics and pattern summaries. No individual trades." },
  { value: "trades", label: "Trades without notes", detail: "Adds up to 25 recent trades: symbol, times, P&L, R, setup, feelings, plan flag, grade." },
  { value: "trades_with_notes", label: "Trades with notes", detail: "Also includes your plan notes and written notes for those trades." },
];

const STYLE_LABEL: Record<(typeof COACHING_STYLES)[number], string> = { direct: "Direct", supportive: "Supportive", analytical: "Analytical" };

/** A ruled form section: its name on the left, its fields on the right. */
function Section({ id, title, description, children }: { id: string; title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="grid scroll-mt-20 grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-3 border-t border-line py-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
        <h2 className="text-[15px] font-medium text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Password() {
  const { toast } = useApp();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/password", { method: "POST", json: { current, next } });
      setCurrent("");
      setNext("");
      toast({ message: "Password changed. Other devices were signed out.", tone: "success" });
    } catch (err) {
      const fields = fieldErrors(err);
      setError(fields.next ?? (err instanceof Error ? err.message : "Couldn't change the password."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section id="password" title="Password" description="Changing it signs out everywhere else.">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[minmax(0,16rem)_minmax(0,16rem)_auto] sm:items-end">
        <Field label="Current password">
          {(p) => <input {...p} type="password" autoComplete="current-password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} required />}
        </Field>
        <Field label="New password">
          {(p) => <input {...p} type="password" autoComplete="new-password" minLength={10} className={inputClass} value={next} onChange={(e) => setNext(e.target.value)} required />}
        </Field>
        <Button type="submit" disabled={busy}>{busy ? "Changing" : "Change password"}</Button>
      </form>
      {error && <p role="alert" className="mt-2 text-[13px] text-loss">{error}</p>}
    </Section>
  );
}

/** A new recovery code for a forgotten password. The old one stops working; the new one is shown once. */
function Recovery() {
  const { data, reload } = useFetch<{ hasCode: boolean }>("/api/auth/recovery");
  const [current, setCurrent] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ recoveryCode: string }>("/api/auth/recovery", { method: "POST", json: { current } });
      setCurrent("");
      setCode(res.recoveryCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make a new code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section id="recovery" title="Recovery code" description={`The way back in if you forget your password: ${BRAND} can't send email. Making a new code replaces the old one.`}>
      {code ? (
        <div className="max-w-md">
          <RecoveryCode code={code} doneLabel="Done" onDone={() => (setCode(null), reload())} />
        </div>
      ) : (
        <>
          {data && !data.hasCode && <p className="mb-3 text-[13.5px] text-warn">This account has no recovery code yet. Make one now, so a forgotten password isn&apos;t the end of this journal.</p>}
          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[minmax(0,16rem)_auto] sm:items-end">
            <Field label="Current password">
              {(p) => <input {...p} type="password" autoComplete="current-password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} required />}
            </Field>
            <Button type="submit" disabled={busy}>{busy ? "Making a code" : data?.hasCode ? "Make a new code" : "Make a recovery code"}</Button>
          </form>
          {error && <p role="alert" className="mt-2 text-[13px] text-loss">{error}</p>}
        </>
      )}
    </Section>
  );
}

export default function SettingsPage() {
  const { settings, saveSettings, user } = useApp();
  if (!settings) return <Spinner label="Loading your settings" />;
  const j = settings.jarvis;

  return (
    <>
      <PageHeader title="Settings" description="Preferences, privacy and your data." />
      <nav aria-label="Settings sections" className="mb-5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {[["profile", "Profile"], ["defaults", "Trading defaults"], ["password", "Password"], ["recovery", "Recovery code"], ["sessions", "Signed-in browsers"], ["accounts", "Accounts"], ["autotags", "Auto-tags"], ["jarvis", "AI Coach"], ["free-ai-keys", "Free AI keys"], ["ai-key", "Anthropic key"], ["privacy", "Privacy"], ["data", "Your data"], ...(user?.isAdmin ? [["status", "System status"], ["ai-cost", "AI cost"], ["errors", "Errors"], ["users", "Users"], ["admin-activity", "Admin activity"], ["signups", "New accounts"], ["market-data", "Market data"], ["coach-voice", "Coach voice"], ["early-access", "Early access"]] : [])].map(([id, l]) => (
          <a key={id} href={`#${id}`} className="py-1 text-ink-soft underline-offset-2 hover:text-ink hover:underline pointer-coarse:py-3">{l}</a>
        ))}
      </nav>

      <Section id="profile" title="Profile">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,20rem)_auto] sm:justify-start">
          <Field label="Display name" hint="Used to greet you">
            {(p) => <input {...p} className={inputClass} defaultValue={settings.displayName} maxLength={40} onBlur={(e) => e.target.value !== settings.displayName && void saveSettings({ displayName: e.target.value })} />}
          </Field>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] text-ink-soft">Theme</span>
            <Segmented label="Theme" value={settings.theme} onChange={(theme) => void saveSettings({ theme })} options={[{ value: "system", label: "System" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
          </div>
        </div>
        <EmailStatus />
      </Section>

      <TradingDefaults />

      <Password />
      <Recovery />
      <Sessions />

      <Accounts />

      <AutoTags />

      <Section id="jarvis" title="AI Coach" description={<>Model and provider are chosen on the <Link href="/jarvis" className="text-ink underline">AI Coach</Link> page, under Model.</>}>
        <div className="divide-y divide-line">
          <Toggle label="Enable the AI Coach" checked={j.enabled} onChange={(v) => void saveSettings({ jarvis: { enabled: v } })} description="When off, the panel is hidden and no messages are processed. Saved history is kept." />
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="text-[14px] font-medium">Coaching style</p>
              <p className="text-[13px] text-muted">How the coach phrases its replies.</p>
            </div>
            <Segmented label="Coaching style" value={j.coachingStyle} onChange={(coachingStyle) => void saveSettings({ jarvis: { coachingStyle } })} options={COACHING_STYLES.map((s) => ({ value: s, label: STYLE_LABEL[s] }))} />
          </div>
          <Toggle label="Behavioural insights" checked={j.behaviouralInsights} onChange={(v) => void saveSettings({ jarvis: { behaviouralInsights: v } })} description="Detects patterns like fast re-entries after losses. Turn off to stop pattern analysis everywhere, including the AI Coach." />
          <Toggle label="Reflection prompts" checked={j.reflectionPrompts} onChange={(v) => void saveSettings({ jarvis: { reflectionPrompts: v } })} description="A reminder on the dashboard about recent trades with no plan answer. Shown in the app only." />
        </div>
      </Section>

      <FreeAiKeys />
      <AiKey isAdmin={!!user?.isAdmin} />
      <Privacy />
      <DataControls />
      {user?.isAdmin && <SystemStatus />}
      {user?.isAdmin && <AiCost />}
      {user?.isAdmin && <ServerErrors />}
      {user?.isAdmin && <Users />}
      {user?.isAdmin && <AdminActivity />}
      {user?.isAdmin && <Signups />}
      {user?.isAdmin && <FredKey />}
      {user?.isAdmin && <CoachVoice />}
      {user?.isAdmin && <EarlyAccess />}
    </>
  );
}

/** Only what the browser knows. An older browser without the list still offers this computer's zone. */
const zones = (): string[] => (typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);

function FeeDefault({ label, value, onSave }: { label: string; value: number; onSave: (v: number) => void }) {
  const [error, setError] = useState<string | undefined>();
  return (
    <Field label={label} error={error}>
      {(p) => (
        <input
          {...p}
          className={cx(inputClass, "num")}
          inputMode="decimal"
          defaultValue={value || ""}
          onBlur={(e) => {
            const next = e.target.value.trim() === "" ? 0 : Number(e.target.value);
            if (!Number.isFinite(next) || next < 0) return setError("Enter 0 or more");
            setError(undefined);
            if (next !== value) onSave(next);
          }}
        />
      )}
    </Field>
  );
}

/** Percent results are worked out from this, and synced accounts start with none because deposits aren't journaled. */
function StartingBalance({ id, name, currency, value }: { id: number; name: string; currency: string; value: number }) {
  const { refresh, toast } = useApp();
  const [error, setError] = useState<string | undefined>();
  return (
    <label className="flex flex-col gap-0.5 text-[12.5px] text-muted">
      Starting balance, {currency}
      <input
        key={value}
        aria-label={`Starting balance of ${name}`}
        className={cx(inputClass, "num h-8 w-32! text-[13px] max-sm:h-11")}
        inputMode="decimal"
        defaultValue={value}
        onBlur={async (e) => {
          const next = Number(e.target.value.trim() || 0);
          if (!Number.isFinite(next) || next < 0) return setError("Enter 0 or more");
          setError(undefined);
          if (next === value) return;
          try {
            await api(`/api/accounts/${id}`, { method: "PATCH", json: { startingBalance: next } });
            await refresh();
            toast({ message: `Starting balance of ${name} saved.`, tone: "success" });
          } catch (err) {
            toast({ message: err instanceof Error ? err.message : "Couldn't save the balance.", tone: "error" });
          }
        }}
      />
      {error && <span className="text-loss">{error}</span>}
    </label>
  );
}

function TradingDefaults() {
  const { settings, saveSettings } = useApp();
  if (!settings) return null;
  const fees = settings.feeDefaults;
  const options = zones();
  return (
    <Section id="defaults" title="Trading defaults" description="Days, calendars and reports follow the time zone you pick here.">
      <div className="grid max-w-md grid-cols-2 gap-4">
        <Field label="Time zone" className="col-span-2" hint="Files with no zone of their own are read in this zone.">
          {(p) => (
            <select {...p} className={inputClass} value={settings.timeZone} onChange={(e) => void saveSettings({ timeZone: e.target.value })}>
              <option value="" disabled>Not set (UTC)</option>
              {options.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          )}
        </Field>
        <FeeDefault label="Commission" value={fees.commission} onSave={(commission) => void saveSettings({ feeDefaults: { ...fees, commission } })} />
        <FeeDefault label="Other fees" value={fees.otherFees} onSave={(otherFees) => void saveSettings({ feeDefaults: { ...fees, otherFees } })} />
      </div>
      <p className="mt-2 text-[13px] text-muted">The two fee amounts start every new trade you log by hand, where you can still change them. Imported and synced trades keep their own.</p>
      <div className="mt-4 grid max-w-2xl gap-4 sm:grid-cols-2">
        <Field label="Daily plan template" hint="Offered when a day's plan is empty.">
          {(p) => <textarea {...p} rows={6} maxLength={2000} className={cx(inputClass, "h-auto py-1.5")} defaultValue={settings.journalTemplates.plan} onBlur={(e) => e.target.value !== settings.journalTemplates.plan && void saveSettings({ journalTemplates: { ...settings.journalTemplates, plan: e.target.value } })} />}
        </Field>
        <Field label="Daily recap template" hint="Offered when a day's recap is empty.">
          {(p) => <textarea {...p} rows={6} maxLength={2000} className={cx(inputClass, "h-auto py-1.5")} defaultValue={settings.journalTemplates.recap} onBlur={(e) => e.target.value !== settings.journalTemplates.recap && void saveSettings({ journalTemplates: { ...settings.journalTemplates, recap: e.target.value } })} />}
        </Field>
      </div>
    </Section>
  );
}

function Accounts() {
  const { accounts, refresh, toast, settings, saveSettings } = useApp();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [balance, setBalance] = useState("10000");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const add = async () => {
    try {
      await api("/api/accounts", { method: "POST", json: { name, broker: "", currency, startingBalance: Number(balance) || 0 } });
      setName((now) => (now === name ? "" : now)); // keep whatever was typed while this saved
      setErrors({});
      await refresh();
    } catch (e) {
      setErrors(fieldErrors(e));
    }
  };
  const archive = async (id: number, archived: boolean) => {
    await api(`/api/accounts/${id}`, { method: "PATCH", json: { archived } });
    await refresh();
    toast({ message: archived ? "Account archived. Its trades stay in your journal." : "Account restored." });
  };

  return (
    <Section id="accounts" title="Trading accounts" description={<>MetaTrader 5 connections are managed under <Link href="/accounts" className="text-ink underline">Accounts &amp; MT5</Link>.</>}>
      <ul className="divide-y divide-line border-y border-line">
        {accounts.filter((a) => a.source !== "backtest").map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="min-w-0 flex-1 basis-48">
              <p className="font-medium">{a.name} {a.archived && <Badge>Archived</Badge>}</p>
              <p className="text-[12.5px] text-muted"><span className="num">{a.currency}</span>, starting <span className="num">{money(a.startingBalance, a.currency)}</span></p>
            </div>
            <StartingBalance id={a.id} name={a.name} currency={a.currency} value={a.startingBalance} />
            {settings?.defaultAccountId === a.id ? (
              <span className="flex items-center gap-1.5 px-3 text-[13px] text-ink"><span aria-hidden className="h-2 w-2 bg-accent" />Default</span>
            ) : (
              !a.archived && <Button size="sm" variant="ghost" onClick={() => void saveSettings({ defaultAccountId: a.id })}>Make default</Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void archive(a.id, !a.archived)}>{a.archived ? "Restore" : "Archive"}</Button>
          </li>
        ))}
      </ul>
      <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_9rem_auto] sm:items-start">
        <Field label="New account name" error={errors.name}>{(p) => <input {...p} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Currency" error={errors.currency}>{(p) => <input {...p} className={cx(inputClass, "num uppercase")} value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value)} />}</Field>
        <Field label="Starting balance" error={errors.startingBalance}>{(p) => <input {...p} className={cx(inputClass, "num")} inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} />}</Field>
        <Button className="sm:mt-[1.5rem]" onClick={add} disabled={!name.trim()}>Add account</Button>
      </div>
    </Section>
  );
}

function Privacy() {
  const { settings, saveSettings, toast } = useApp();
  const [activity, setActivity] = useState<{ events: ActivityEvent[]; types: Record<string, string> } | null>(null);
  const [preview, setPreview] = useState<{ provider: string; external: boolean; disclosure: string[] } | null>(null);
  const loadActivity = useCallback(() => api<NonNullable<typeof activity>>("/api/activity").then(setActivity), []);
  // Re-read both whenever a setting changes, since sharing and tracking affect them.
  useEffect(() => {
    api<NonNullable<typeof activity>>("/api/activity").then(setActivity);
    api<NonNullable<typeof preview>>("/api/jarvis/context").then(setPreview);
  }, [settings]);
  if (!settings) return null;
  const j = settings.jarvis;

  return (
    <Section id="privacy" title="Privacy" description="What the AI Coach can use, what is recorded, and what is sent to an AI provider.">
      <div className="space-y-5">
        <section>
          <h3 className="text-[14px] font-medium">Sharing with external AI providers</h3>
          <p className="mt-1 text-[13px] text-muted">Applies only when a provider such as Anthropic is active. Demo mode never sends anything.</p>
          <div role="radiogroup" aria-label="Sharing level" className="mt-2 divide-y divide-line border-y border-line">
            {SHARING.map((s) => {
              const on = j.sharing === s.value;
              return (
                <button key={s.value} type="button" role="radio" aria-checked={on} onClick={() => void saveSettings({ jarvis: { sharing: s.value } })} className="flex w-full items-start gap-3 py-2.5 text-left hover:bg-raised">
                  <span aria-hidden className={cx("mt-1 h-3 w-3 shrink-0 border", on ? "border-accent bg-accent" : "border-line-strong")} />
                  <span>
                    <span className="block text-[14px] font-medium">{s.label}</span>
                    <span className="block text-[13px] text-muted">{s.detail}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {preview && (
            <div className="mt-3 bg-sunken p-3 text-[13px]">
              <p className="font-medium">
                Right now, a message would go to {preview.provider}
                {preview.external ? " and include:" : ". It runs in your browser; nothing is sent to a provider."}
              </p>
              {preview.external && (
                <ul className="mt-1 list-disc pl-5 text-ink-soft">
                  {preview.disclosure.map((d) => <li key={d}>{d}</li>)}
                  <li>The last 20 messages of the conversation</li>
                </ul>
              )}
              <p className="mt-2 text-muted">Your API key, account balances and the activity log are never sent.</p>
            </div>
          )}
        </section>

        <section className="divide-y divide-line border-y border-line">
          <Toggle label="AI Coach memory" checked={j.memoryEnabled} onChange={(v) => void saveSettings({ jarvis: { memoryEnabled: v } })} description={<>Lets the coach use the notes you&apos;ve asked it to remember. Manage them on the <Link href="/jarvis" className="underline">AI Coach</Link> page, under Memory.</>} />
          <Toggle
            label="Record app activity"
            checked={settings.activityTracking}
            onChange={async (v) => {
              await saveSettings({ activityTracking: v });
              toast({ message: v ? "Activity recording is on. Nothing is sent anywhere." : "Activity recording paused." });
            }}
            description={`Off by default. When on, ${BRAND} keeps a log of the actions below in your account. It isn't sent to the AI Coach or any provider.`}
          />
        </section>

        {activity && (
          <section>
            <h3 className="text-[14px] font-medium">What activity recording captures</h3>
            <ul className="mt-2 grid gap-x-6 gap-y-1 text-[13px] text-ink-soft sm:grid-cols-2">
              {Object.entries(activity.types).map(([k, v]) => (
                <li key={k}><code className="num text-[12px] text-muted">{k}</code>: {v}</li>
              ))}
            </ul>
            <p className="mt-2 text-[13px] text-muted">{BRAND} does not record page views, clicks, keystrokes, time on page, or chat content.</p>
            <div className="mt-4 flex items-center justify-between gap-3">
              <h3 className="text-[14px] font-medium">Recorded events (<span className="num">{activity.events.length}</span>)</h3>
              <Button size="sm" variant="danger" disabled={!activity.events.length} onClick={async () => { await api("/api/activity", { method: "DELETE" }); await loadActivity(); }}>Delete log</Button>
            </div>
            {activity.events.length === 0 ? (
              <p className="mt-2 text-[13px] text-muted">Nothing recorded.</p>
            ) : (
              <ul className="mt-2 max-h-56 divide-y divide-line overflow-y-auto border-y border-line text-[12.5px]" tabIndex={0} aria-label="Recorded events, local time">
                {activity.events.map((e) => (
                  <li key={e.id} className="flex gap-3 py-1.5">
                    <span className="num whitespace-nowrap text-muted">{dateTime(e.createdAt)}</span>
                    <code className="num">{e.type}</code>
                    <code className="num truncate text-muted">{JSON.stringify(e.detail)}</code>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </Section>
  );
}

/** The sign-in email and whether it's confirmed; an unconfirmed one can ask for a fresh link. */
function EmailStatus() {
  const { user, toast } = useApp();
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const send = async () => {
    setBusy(true);
    try {
      await api("/api/auth/verify-email/send", { method: "POST" });
      toast({ message: `Link sent to ${user.email}. It works once and expires in 24 hours.` });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't send it.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px]" data-testid="email-status">
      <span className="text-ink-soft">Email</span>
      <span className="min-w-0 break-all font-medium">{user.email}</span>
      {user.emailVerified ? (
        <Badge tone="profit">Confirmed</Badge>
      ) : (
        <>
          <Badge tone="warn">Not confirmed</Badge>
          <Button size="sm" variant="secondary" onClick={() => void send()} disabled={busy}>{busy ? "Sending" : "Send the link again"}</Button>
        </>
      )}
    </div>
  );
}

/** Closes the account for good. The password, not a typed word, because this can't be undone. */
function DeleteAccount() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirm(`Delete your ${BRAND} account and everything in it? This can't be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/account", { method: "DELETE", json: { password } });
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload: this session no longer exists
      window.location.assign("/home");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete the account.");
      setBusy(false);
    }
  };
  return (
    <form onSubmit={remove} className="border-t border-line pt-4">
      <h3 className="text-[14px] font-medium">Delete your account</h3>
      <p className="mt-1 max-w-2xl text-[13px] text-muted">Permanently deletes everything above, then the account itself: you&apos;re signed out everywhere and this email can sign up again as a new account. Export first if you want a copy.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
        <Field label="Your password" error={error ?? undefined} className="sm:w-64">
          {(p) => <input {...p} type="password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />}
        </Field>
        <Button type="submit" variant="danger" className="sm:mt-6" disabled={busy || !password}>{busy ? "Deleting" : "Delete my account"}</Button>
      </div>
    </form>
  );
}

function DataControls() {
  const { refresh, toast } = useApp();
  const [confirmText, setConfirmText] = useState("");

  return (
    <Section id="data" title="Your data" description="Everything in your journal, kept in your account.">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <a href="/api/data" className="inline-flex h-9 items-center border border-line-strong px-3.5 text-sm font-medium transition-colors hover:bg-raised" download>
            Export everything (JSON)
          </a>
        </div>
        <div className="border-t border-line pt-4">
          <h3 className="text-[14px] font-medium">Delete all data</h3>
          <p className="mt-1 max-w-2xl text-[13px] text-muted">Permanently removes trades, accounts, attachments, settings, AI Coach conversations, memories and the activity log. Your sign-in stays. Export first if you want a copy.</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="confirm-delete" className="sr-only">Type DELETE to confirm</label>
            <input id="confirm-delete" className={cx(inputClass, "sm:w-56")} placeholder="Type DELETE to confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
            <Button
              variant="danger"
              disabled={confirmText !== "DELETE"}
              onClick={async () => {
                await api("/api/data", { method: "DELETE", json: { confirm: "DELETE" } });
                setConfirmText("");
                await refresh();
                toast({ message: "All data deleted." });
              }}
            >
              Delete everything
            </Button>
          </div>
        </div>
        <DeleteAccount />
      </div>
    </Section>
  );
}

interface TagRule {
  id: number;
  tag: string;
  conditions: RuleCondition[];
  tagged: number;
}

const WEEKDAY_LABELS: Record<string, string> = { "0": "Sunday", "1": "Monday", "2": "Tuesday", "3": "Wednesday", "4": "Thursday", "5": "Friday", "6": "Saturday" };
const valueLabel = (field: RuleField, v: string) => (field === "session" ? (SESSION_LABELS[v] ?? v) : field === "weekday" ? WEEKDAY_LABELS[v] : field === "hour" ? `${v.padStart(2, "0")}:00` : v);
const conditionText = (c: RuleCondition) => `${RULE_FIELDS[c.field].label.toLowerCase()} ${OP_LABELS[c.op]} ${valueLabel(c.field, c.value)}`;
const blankCondition = (): RuleCondition => ({ field: "symbol", op: "is", value: "" });

function AutoTags() {
  const { toast, refresh } = useApp();
  const { data, reload } = useFetch<{ rules: TagRule[] }>("/api/tag-rules");
  const [tag, setTag] = useState("");
  const [conditions, setConditions] = useState<RuleCondition[]>([blankCondition()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const setCondition = (i: number, patch: Partial<RuleCondition>) => setConditions((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ tagged: number }>("/api/tag-rules", { method: "POST", json: { tag, conditions } });
      toast({ message: `Rule saved. ${r.tagged} trade${r.tagged === 1 ? "" : "s"} tagged ${tag}.`, tone: "success" });
      setTag("");
      setConditions([blankCondition()]);
      setErrors({});
      reload();
      await refresh();
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(fe);
      if (!Object.keys(fe).length) toast({ message: err instanceof Error ? err.message : "Couldn't save the rule.", tone: "error" });
    }
  };
  const remove = async (r: TagRule) => {
    try {
      await api(`/api/tag-rules/${r.id}`, { method: "DELETE" });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't delete the rule.", tone: "error" });
    }
  };

  return (
    <Section id="autotags" title="Auto-tags" description="Tags added for you when a trade matches. A rule tags each trade once: remove the tag from a trade and it stays removed. Rules about the result wait until the trade closes.">
      {data?.rules.length ? (
        <ul className="mb-4 divide-y divide-line border-y border-line" data-testid="tag-rules">
          {data.rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13.5px]">
              <Badge tone="accent">{r.tag}</Badge>
              <span className="order-last min-w-0 basis-full text-ink-soft sm:order-none sm:flex-1 sm:basis-0">when {r.conditions.map(conditionText).join(", and ")}</span>
              <span className="num text-[12.5px] text-muted">{r.tagged} tagged</span>
              <Button size="sm" variant="ghost" aria-label={`Delete the ${r.tag} rule`} onClick={() => void remove(r)}>Delete</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-[13.5px] text-muted">No rules yet.</p>
      )}
      <form onSubmit={add} className="flex max-w-3xl flex-col gap-3" noValidate>
        <Field label="Tag" error={errors.tag} className="sm:w-64">{(p) => <input {...p} className={inputClass} maxLength={30} placeholder="Quick loss" value={tag} onChange={(e) => setTag(e.target.value)} />}</Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[13px] text-ink-soft">When all of these are true</legend>
          {conditions.map((c, i) => {
            const f = RULE_FIELDS[c.field];
            const err = errors[`conditions.${i}.value`] ?? errors[`conditions.${i}.op`];
            return (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:grid-cols-[12rem_10rem_minmax(0,1fr)_auto]">
                <label className="sr-only" htmlFor={`cond-field-${i}`}>Condition {i + 1}</label>
                <select id={`cond-field-${i}`} className={inputClass} value={c.field} onChange={(e) => { const field = e.target.value as RuleField; const nf = RULE_FIELDS[field]; setCondition(i, { field, op: nf.ops[0], value: "options" in nf ? nf.options[0] : "" }); }}>
                  {Object.entries(RULE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
                <label className="sr-only" htmlFor={`cond-op-${i}`}>Comparison {i + 1}</label>
                <select id={`cond-op-${i}`} className={inputClass} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value })}>
                  {f.ops.map((o) => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
                </select>
                <label className="sr-only" htmlFor={`cond-value-${i}`}>Value {i + 1}</label>
                {"options" in f ? (
                  <select id={`cond-value-${i}`} className={inputClass} value={c.value} onChange={(e) => setCondition(i, { value: e.target.value })}>
                    {f.options.map((o) => <option key={o} value={o}>{valueLabel(c.field, o)}</option>)}
                  </select>
                ) : (
                  <input id={`cond-value-${i}`} className={cx(inputClass, c.field !== "symbol" && "num")} inputMode={c.field === "symbol" ? undefined : "decimal"} aria-invalid={err ? true : undefined} value={c.value} placeholder={c.field === "symbol" ? "EURUSD" : c.field === "hour" ? "0 to 23" : ""} onChange={(e) => setCondition(i, { value: e.target.value })} />
                )}
                <Button type="button" variant="ghost" size="sm" className="self-center" disabled={conditions.length === 1} aria-label={`Remove condition ${i + 1}`} onClick={() => setConditions((cs) => cs.filter((_, j) => j !== i))}>Remove</Button>
                {err && <p className="col-span-full text-[12.5px] text-loss">{err}</p>}
              </div>
            );
          })}
          {errors.conditions && <p className="text-[12.5px] text-loss">{errors.conditions}</p>}
        </fieldset>
        <p className="text-[12.5px] text-muted">Hours and days are in your time zone. News means a timed high-impact event in your Economic calendar for a currency the symbol names; a symbol naming none, like a stock, counts every currency.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={conditions.length >= 5} onClick={() => setConditions((cs) => [...cs, blankCondition()])}>Add a condition</Button>
          <Button type="submit" variant="primary">Save rule</Button>
        </div>
      </form>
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

type KeyCall = (init: Parameters<typeof api>[1], done: string) => Promise<void>;

/** Save, check and remove one secret key. The key never comes back from the server; `extra` adds controls that share the busy state. */
function KeyForm({ endpoint, provider, saved, label, hint, savedMessage, removeLabel, removedMessage, reload, extra }: {
  endpoint: string;
  /** For endpoints that keep keys for several providers. */
  provider?: string;
  saved: boolean;
  label: [empty: string, replace: string];
  hint: string;
  savedMessage: string;
  removeLabel: string;
  removedMessage: string;
  reload: () => void;
  extra?: (call: KeyCall, busy: boolean) => React.ReactNode;
}) {
  const { toast } = useApp();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const call: KeyCall = async (init, done) => {
    setBusy(true);
    setError(null);
    try {
      await api(provider ? `${endpoint}?provider=${provider}` : endpoint, init);
      setKey("");
      toast({ message: done, tone: "success" });
      reload();
    } catch (err) {
      setError(fieldErrors(err).key ?? (err instanceof Error ? err.message : "Couldn't save it."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form onSubmit={(e) => (e.preventDefault(), void call({ method: "PUT", json: provider ? { key, provider } : { key } }, savedMessage))} className="grid gap-3 sm:grid-cols-[minmax(0,22rem)_auto] sm:items-end">
        <Field label={saved ? label[1] : label[0]} hint={hint}>
          {(p) => <input {...p} type="password" autoComplete="off" spellCheck={false} className={inputClass} value={key} onChange={(e) => setKey(e.target.value)} required />}
        </Field>
        <Button type="submit" disabled={busy}>{busy ? "Checking" : "Save key"}</Button>
      </form>
      {error && <p role="alert" className="text-[13px] text-loss">{error}</p>}
      {saved && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void call({ method: "DELETE" }, removedMessage)}>{removeLabel}</Button>}
      {extra?.(call, busy)}
    </>
  );
}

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

/** This account's own Anthropic key, and for administrators whether accounts without one may use the site's. */
const FREE_KEYS = [
  {
    id: "gemini",
    name: "Google Gemini",
    where: "Get one free at aistudio.google.com/apikey (a Google account, no card).",
    data: `On Google's free tier, Google may use what ${BRAND} sends to improve its products, and people at Google may read it. Google also limits its free tier to developers and to people outside the EU, UK and Switzerland.`,
  },
  {
    id: "groq",
    name: "Groq",
    where: "Get one free at console.groq.com/keys (an email sign-up, no card).",
    data: "Groq runs open models such as Llama very fast. Its free plan has daily limits.",
  },
] as const;

/** Each account's own keys for providers with a free tier. Jarvis never shares these between accounts. */
function FreeAiKeys() {
  const { data, reload } = useFetch<{ free: Record<(typeof FREE_KEYS)[number]["id"], boolean> }>("/api/jarvis/key");
  return (
    <Section
      id="free-ai-keys"
      title="Free AI keys"
      description={`Your own free key from Google Gemini or Groq lets the AI Coach use a full-size model at no cost. ${BRAND} sends what's listed under Privacy to that company. Keys are stored encrypted and never shown again. Choose the model under AI Coach → Model.`}
    >
      {data && (
        <div className="space-y-6" data-testid="free-ai-keys">
          {FREE_KEYS.map((p) => (
            <div key={p.id} className="space-y-3">
              <p className="text-[13.5px]">
                <span className="font-medium">{p.name}</span>: {data.free[p.id] ? "key saved" : "no key"}
              </p>
              <p className="text-[13px] text-ink-soft">{p.where} {p.data}</p>
              <KeyForm
                endpoint="/api/jarvis/key"
                provider={p.id}
                saved={data.free[p.id]}
                label={[`Your ${p.name} key`, `Replace your ${p.name} key`]}
                hint={`${BRAND} checks it with ${p.name} before saving.`}
                savedMessage={`${p.name} key saved.`}
                removeLabel={`Remove my ${p.name} key`}
                removedMessage={`${p.name} key removed.`}
                reload={reload}
              />
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function AiKey({ isAdmin }: { isAdmin: boolean }) {
  const { data, reload } = useFetch<{ ownKey: boolean; using: "own" | "owner" | "paused" | "none"; ownerSharing: boolean; ownerHasKey: boolean }>("/api/jarvis/key");
  const using = {
    own: "Your own key: you pay Anthropic for what you use.",
    owner: "The site's key, shared with this account.",
    paused: "None for now: the site's key has reached this month's budget. Add your own key, or use one of the free providers.",
    none: "No Anthropic key: the AI Coach uses one of the free providers.",
  } as const;

  return (
    <Section id="ai-key" title="Anthropic key" description="The Anthropic key the AI Coach uses for this account. A saved key is stored encrypted and never shown again, not even to you.">
      {data && (
        <div className="space-y-4" data-testid="ai-key">
          <p className="text-[13.5px] text-ink-soft">Using now: <span className="font-medium text-ink">{using[data.using]}</span></p>
          <KeyForm
            endpoint="/api/jarvis/key"
            saved={data.ownKey}
            label={["Your Anthropic key", "Replace your key"]}
            hint={`Starts with sk-ant-. ${BRAND} checks it with Anthropic before saving.`}
            savedMessage="Key saved."
            removeLabel="Remove my key"
            removedMessage="Key removed."
            reload={reload}
            extra={(call, busy) =>
              isAdmin && (
                <Toggle
                  label="Share the site's key with accounts that have none"
                  checked={data.ownerSharing}
                  disabled={busy}
                  onChange={(share) => void call({ method: "PATCH", json: { share } }, share ? "The site's key is shared." : "The site's key is no longer shared.")}
                  description={data.ownerHasKey ? "The site's key is ANTHROPIC_API_KEY on the server; administrators always use it. Shared, each account is held to the message limits under AI cost." : "ANTHROPIC_API_KEY isn't set on the server, so there's nothing to share yet."}
                />
              )
            }
          />
        </div>
      )}
    </Section>
  );
}

interface SessionInfo {
  id: number;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

/** Every browser signed in to this account, and a way to sign the others out. */
function Sessions() {
  const { toast } = useApp();
  const { data, error, reload } = useFetch<{ sessions: SessionInfo[] }>("/api/auth/sessions");
  const end = async (id?: number) => {
    try {
      await api("/api/auth/sessions", { method: "DELETE", json: id ? { id } : {} });
      reload();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : "Couldn't sign it out.", tone: "error" });
    }
  };
  const others = data?.sessions.filter((s) => !s.current).length ?? 0;
  return (
    <Section id="sessions" title="Signed-in browsers" description="A browser stays signed in for up to 14 days, and is signed out after 3 days without use.">
      {error && !data && <p className="text-[13.5px] text-loss">{error}</p>}
      {data && (
        <>
          <ul className="divide-y divide-line border-y border-line" data-testid="sessions">
            {data.sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 text-[13.5px]">
                  <p className="font-medium text-ink">
                    Signed in <span className="num">{dateTime(s.createdAt)}</span>
                    {s.current && <Badge className="ml-2">This browser</Badge>}
                  </p>
                  <p className="text-muted">Signs out by <span className="num">{dateTime(s.expiresAt)}</span> unless used</p>
                </div>
                {!s.current && <Button size="sm" variant="ghost" onClick={() => void end(s.id)}>Sign out</Button>}
              </li>
            ))}
          </ul>
          {others > 0 && <Button className="mt-3" onClick={() => void end()}>Sign out every other browser</Button>}
        </>
      )}
    </Section>
  );
}

/** Whether anyone can make an account. Administrators only. */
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

