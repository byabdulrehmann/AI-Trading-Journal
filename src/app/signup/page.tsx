"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { Button, Field, Notice, inputClass } from "@/components/ui";
import { AuthFrame, RecoveryCode, authLink } from "@/components/AuthFrame";
import { BRAND } from "@/lib/brand";

// eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload so shared state loads for this session
const openJournal = () => window.location.assign("/");

export default function SignupPage() {
  const [ready, setReady] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(true);
  const [open, setOpen] = useState(true);

  // Always the form, even for a browser that's still signed in: creating an account signs in as that account.
  useEffect(() => {
    api<{ signupOpen: boolean }>("/api/auth/me").then(
      (me) => (setReady(true), setOpen(me.signupOpen)),
      () => setFormError(`${BRAND} couldn't reach its database. Check that the server is running, then reload.`),
    );
  }, []);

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
      const res = await api<{ recoveryCode: string; emailSent: boolean }>("/api/auth/signup", { method: "POST", json: { email, password, name, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
      setEmailSent(res.emailSent);
      setCode(res.recoveryCode);
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(fields);
      if (!Object.keys(fields).length) setFormError(err instanceof Error ? err.message : "Couldn't create the account.");
    } finally {
      setBusy(false);
    }
  }

  if (code) {
    return (
      <AuthFrame
        title="Save your recovery code"
        intro={emailSent ? `Your account is ready, and we've sent a link to ${email} to confirm it's yours. One last thing before your journal opens.` : "Your account is ready. One last thing before your journal opens. You can send the confirmation email again from Settings."}
      >
        <RecoveryCode code={code} onDone={openJournal} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="Create your account"
      intro="Your own private trading journal. Only you can see what's in it."
      footer={<p>Already have an account? <Link href="/login" className={authLink}>Sign in</Link></p>}
    >
      {!open && <Notice tone="warn">New accounts aren&apos;t open right now. If you already have one, sign in.</Notice>}
      <form onSubmit={submit} noValidate className="space-y-3.5" hidden={!open}>
        <Field label="Name (optional)" error={errors.name}>
          {(p) => <input {...p} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}
        </Field>
        <Field label="Email" error={errors.email}>
          {(p) => <input {...p} type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus required />}
        </Field>
        <Field label="Password" error={errors.password} hint="At least 10 characters. You'll also get a recovery code in case you forget it.">
          {(p) => <input {...p} type="password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />}
        </Field>
        <Field label="Repeat password" error={errors.confirm}>
          {(p) => <input {...p} type="password" className={inputClass} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}
        </Field>
        {formError && <Notice tone="loss">{formError}</Notice>}
        <p className="text-[12.5px] text-muted">By creating an account you agree to the <Link href="/terms" className={authLink}>Terms</Link> and the <Link href="/privacy" className={authLink}>Privacy Policy</Link>.</p>
        <Button type="submit" variant="primary" className="w-full" disabled={busy || !ready}>
          {busy ? "One moment" : "Create account"}
        </Button>
      </form>
    </AuthFrame>
  );
}
