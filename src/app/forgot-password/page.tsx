"use client";

import Link from "next/link";
import { useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { Button, Field, Notice, inputClass } from "@/components/ui";
import { AuthFrame, RecoveryCode, authLink } from "@/components/AuthFrame";

// eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload so shared state loads for this session
const openJournal = () => window.location.assign("/");

export default function ForgotPasswordPage() {
  const [useCode, setUseCode] = useState(false);
  return useCode ? <WithRecoveryCode onBack={() => setUseCode(false)} /> : <WithEmail onUseCode={() => setUseCode(true)} />;
}

/** The usual way: a one-time link by email. The answer never says whether the address has an account. */
function WithEmail({ onUseCode }: { onUseCode: () => void }) {
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      await api("/api/auth/forgot", { method: "POST", json: { email } });
      setSent(true);
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(fields);
      if (!Object.keys(fields).length) setFormError(err instanceof Error ? err.message : "Couldn't send the link.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthFrame
        title="Check your email"
        intro={`If ${email} has an account, a link to choose a new password is on its way. It works once and expires in an hour.`}
        footer={<p>Remembered it? <Link href="/login" className={authLink}>Sign in</Link></p>}
      >
        <p className="text-[13px] text-muted">Nothing after a few minutes? Check your spam folder, or <button type="button" className={authLink} onClick={() => setSent(false)}>try again</button>.</p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="Reset your password"
      intro="Enter your account's email and we'll send you a link to choose a new password."
      footer={<p>Remembered it? <Link href="/login" className={authLink}>Sign in</Link></p>}
    >
      <form onSubmit={submit} noValidate className="space-y-3.5">
        <Field label="Email" error={errors.email}>
          {(p) => <input {...p} type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus required />}
        </Field>
        {formError && <Notice tone="loss">{formError}</Notice>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "One moment" : "Email me a link"}
        </Button>
      </form>
      <p className="mt-4 text-[13px] text-muted">Can&apos;t get into that email account? <button type="button" className={authLink} onClick={onUseCode}>Use your recovery code</button>.</p>
    </AuthFrame>
  );
}

/** The fallback for a lost email account: the recovery code saved at sign-up. */
function WithRecoveryCode({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    if (password !== confirm) {
      setErrors({ confirm: "These passwords don't match." });
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ recoveryCode: string }>("/api/auth/reset", { method: "POST", json: { email, code, password } });
      setFresh(res.recoveryCode);
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(fields);
      if (!Object.keys(fields).length) setFormError(err instanceof Error ? err.message : "Couldn't reset the password.");
    } finally {
      setBusy(false);
    }
  }

  if (fresh) {
    return (
      <AuthFrame title="Password changed" intro="You're signed in, and every other device has been signed out. Your old recovery code no longer works.">
        <RecoveryCode code={fresh} onDone={openJournal} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="Reset with your recovery code"
      intro="Use the recovery code you saved when you created your account, or the newest one from Settings."
      footer={<p><button type="button" className={authLink} onClick={onBack}>Email me a link instead</button></p>}
    >
      <form onSubmit={submit} noValidate className="space-y-3.5">
        <Field label="Email" error={errors.email}>
          {(p) => <input {...p} type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus required />}
        </Field>
        <Field label="Recovery code" error={errors.code} hint="Four groups of five letters and numbers.">
          {(p) => <input {...p} className={`${inputClass} font-mono uppercase`} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" spellCheck={false} placeholder="ABCDE-FGHJK-LMNPQ-RSTUV" required />}
        </Field>
        <Field label="New password" error={errors.password} hint="At least 10 characters.">
          {(p) => <input {...p} type="password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />}
        </Field>
        <Field label="Repeat new password" error={errors.confirm}>
          {(p) => <input {...p} type="password" className={inputClass} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}
        </Field>
        {formError && <Notice tone="loss">{formError}</Notice>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "One moment" : "Set new password"}
        </Button>
      </form>
      <p className="mt-4 text-[13px] text-muted">No recovery code and no access to the email? Nobody can read your password back, so this account can&apos;t be reopened. You can <Link href="/signup" className={authLink}>create a new account</Link> instead.</p>
    </AuthFrame>
  );
}
