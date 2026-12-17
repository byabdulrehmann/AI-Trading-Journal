"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { Button, Field, Notice, inputClass } from "@/components/ui";
import { AuthFrame, authLink } from "@/components/AuthFrame";

type State = "setup" | "code" | "passed";

// eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload, so the portal loads with admin rights
const openAdmin = () => window.location.assign("/admin");
const footer = <p>Not now? <Link href="/" className={authLink}>Back to your journal</Link></p>;

/** Two-step sign-in for administrators: set up an authenticator app, or enter its code to open the admin portal. */
export default function TwoStepPage() {
  const [status, setStatus] = useState<{ state: State; backupCodesLeft: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api<{ state: State; backupCodesLeft: number | null }>("/api/auth/two-step").then(setStatus, (e: Error) => setError(e.message));
  useEffect(() => void load(), []);

  if (error) return <AuthFrame title="Two-step sign-in" intro="Only administrators use this page." footer={footer}><Notice tone="loss">{error}</Notice></AuthFrame>;
  if (!status) return <AuthFrame title="Two-step sign-in" intro="One moment." footer={footer}><span /></AuthFrame>;
  if (status.state === "setup") return <Setup />;
  if (status.state === "code") return <EnterCode />;
  return <Passed left={status.backupCodesLeft ?? 0} onOff={() => void load()} />;
}

function CodeForm({ action, label, hint, submitLabel, onDone }: { action: "enable" | "verify"; label: string; hint: string; submitLabel: string; onDone: (r: { backupCodes?: string[] }) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      onDone(await api<{ backupCodes?: string[] }>("/api/auth/two-step", { method: "POST", json: { action, code } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-3.5">
      <Field label={label} hint={hint}>
        {(p) => <input {...p} className={`${inputClass} font-mono tracking-[0.12em]`} value={code} onChange={(e) => setCode(e.target.value)} inputMode={action === "enable" ? "numeric" : "text"} autoComplete="one-time-code" autoFocus required maxLength={40} />}
      </Field>
      {error && <Notice tone="loss">{error}</Notice>}
      <Button type="submit" variant="primary" className="w-full" disabled={busy || !code.trim()}>{busy ? "Checking" : submitLabel}</Button>
    </form>
  );
}

function EnterCode() {
  return (
    <AuthFrame title="Confirm it's you" intro="Enter the 6-digit code from your authenticator app to open the admin portal. You'll be asked again after 12 hours." footer={footer}>
      <CodeForm action="verify" label="Code" hint="Lost your phone? Enter one of your backup codes instead." submitLabel="Open the admin portal" onDone={openAdmin} />
    </AuthFrame>
  );
}

function Setup() {
  const [secret, setSecret] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const start = () => api<{ secret: string; uri: string; qr: string }>("/api/auth/two-step", { method: "POST", json: { action: "start" } }).then(setSecret, (e: Error) => setError(e.message));
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false));

  if (codes) {
    return (
      <AuthFrame title="Save your backup codes" intro="If you lose your phone, each of these opens the admin portal once. Keep them in a password manager. They won't be shown again." footer={footer}>
        <div className="space-y-4" data-testid="backup-codes">
          <output className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-control border border-line-strong bg-surface px-3 py-3 font-mono text-[15px] tracking-[0.06em] text-ink select-all" aria-label="Backup codes">
            {codes.map((c) => <span key={c}>{c}</span>)}
          </output>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void copy(codes.join("\n"))}>{copied ? "Copied" : "Copy codes"}</Button>
            <Button variant="primary" className="flex-1" onClick={openAdmin}>I&apos;ve saved them, open Admin</Button>
          </div>
        </div>
      </AuthFrame>
    );
  }

  if (!secret) {
    return (
      <AuthFrame title="Turn on two-step sign-in" intro="Administrators need a code from an authenticator app as well as their password. It takes a minute, and you need your phone." footer={footer}>
        <div className="space-y-3.5">
          <p className="text-[14px] text-ink-soft">Any authenticator app works: Google Authenticator, Microsoft Authenticator, 1Password, Authy and others.</p>
          {error && <Notice tone="loss">{error}</Notice>}
          <Button variant="primary" className="w-full" onClick={() => void start()}>Set up the app</Button>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Add this account to the app" intro="In the app, add an account and scan this code, or choose to enter the setup key. Then type the 6-digit code it shows." footer={footer}>
      <div className="space-y-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- a data URL made on the server; next/image has nothing to optimise */}
        <img src={secret.qr} alt="QR code that adds this account to your authenticator app" className="mx-auto block h-auto max-w-full rounded-control [image-rendering:pixelated]" data-testid="setup-qr" />
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink">Or enter the setup key</p>
          <output className="block rounded-control border border-line-strong bg-surface px-3 py-3 text-center font-mono text-[15px] tracking-[0.08em] text-ink select-all" aria-label="Setup key" data-testid="setup-key">
            {secret.secret.match(/.{1,4}/g)!.join(" ")}
          </output>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            <button type="button" className={authLink} onClick={() => void copy(secret.secret)}>{copied ? "Copied" : "Copy key"}</button>
            <a href={secret.uri} className={authLink}>On this phone? Open it in the app</a>
          </div>
        </div>
        <CodeForm action="enable" label="6-digit code from the app" hint="The code changes every 30 seconds; enter the one showing now." submitLabel="Turn it on" onDone={(r) => setCodes(r.backupCodes ?? [])} />
      </div>
    </AuthFrame>
  );
}

function Passed({ left, onOff }: { left: number; onOff: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function turnOff(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api("/api/auth/two-step", { method: "DELETE", json: { password } });
      onOff();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Two-step sign-in is on" intro={`This session can open the admin portal. ${left} backup code${left === 1 ? "" : "s"} left.`} footer={footer}>
      <div className="space-y-5">
        <Button variant="primary" className="w-full" onClick={openAdmin}>Open the admin portal</Button>
        <form onSubmit={turnOff} noValidate className="space-y-3 border-t border-line pt-5">
          <p className="text-[13.5px] text-ink-soft">New phone? Turn two-step off with your password, then set it up again on the new phone. Until you do, no session has admin rights.</p>
          <Field label="Password">
            {(p) => <input {...p} type="password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />}
          </Field>
          {error && <Notice tone="loss">{error}</Notice>}
          <Button type="submit" variant="secondary" disabled={busy || !password}>{busy ? "One moment" : "Turn off two-step sign-in"}</Button>
        </form>
      </div>
    </AuthFrame>
  );
}
