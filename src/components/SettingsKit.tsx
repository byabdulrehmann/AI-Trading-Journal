"use client";

import { useState } from "react";
import { api, fieldErrors } from "@/lib/client/api";
import { useApp } from "@/lib/client/app-state";
import { Button, Field, inputClass } from "@/components/ui";

/** A ruled form section: its name on the left, its fields on the right. */
export function Section({ id, title, description, children }: { id: string; title: string; description?: React.ReactNode; children: React.ReactNode }) {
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

export type KeyCall = (init: Parameters<typeof api>[1], done: string) => Promise<void>;

/** Save, check and remove one secret key. The key never comes back from the server; `extra` adds controls that share the busy state. */
export function KeyForm({ endpoint, provider, saved, label, hint, savedMessage, removeLabel, removedMessage, reload, extra }: {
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
