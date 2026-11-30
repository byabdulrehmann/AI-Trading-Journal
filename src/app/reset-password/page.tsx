"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { Button, Field, Notice, inputClass } from "@/components/ui";
import { AuthFrame, authLink } from "@/components/AuthFrame";

// eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload so shared state loads for this session
const openJournal = () => window.location.assign("/");

/** Where the reset email's link lands. The token is after # in the link, so it never reaches a server log. */
export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useRef(false);

  useEffect(() => {
    // Once: the hash is cleared below, and development runs effects twice.
    if (read.current) return;
    read.current = true;
    // Read once, then off the address bar, so it isn't left in history or shared by copying the URL.
    setToken(window.location.hash.slice(1));
    window.history.replaceState(null, "", window.location.pathname);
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
      await api("/api/auth/reset-link", { method: "POST", json: { token, password } });
      openJournal();
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(fields);
      if (!Object.keys(fields).length) setFormError(err instanceof Error ? err.message : "Couldn't reset the password.");
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title="Choose a new password"
      intro="Every browser signed in to this account will be signed out."
      footer={<p>Link expired? <Link href="/forgot-password" className={authLink}>Send a new one</Link></p>}
    >
      {token === "" ? (
        <Notice tone="loss">This page needs the link from the email. Open it again from there, or ask for a new one.</Notice>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-3.5">
          <Field label="New password" error={errors.password} hint="At least 10 characters.">
            {(p) => <input {...p} type="password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus required />}
          </Field>
          <Field label="Repeat new password" error={errors.confirm}>
            {(p) => <input {...p} type="password" className={inputClass} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}
          </Field>
          {formError && <Notice tone="loss">{formError}</Notice>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || token === null}>
            {busy ? "One moment" : "Set new password"}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}
