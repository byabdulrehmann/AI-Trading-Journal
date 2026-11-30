"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { Notice } from "@/components/ui";
import { AuthFrame, authLink } from "@/components/AuthFrame";

/** Where the confirmation email's link lands. The token is after # in the link, so it never reaches a server log. */
export default function VerifyEmailPage() {
  const [state, setState] = useState<"checking" | "done" | "failed">("checking");
  const [message, setMessage] = useState("");
  const started = useRef(false);

  useEffect(() => {
    // Once: the token is single-use, and development runs effects twice.
    if (started.current) return;
    started.current = true;
    const token = window.location.hash.slice(1);
    // Off the address bar, so it isn't left in history or shared by copying the URL.
    window.history.replaceState(null, "", window.location.pathname);
    api("/api/auth/verify-email", { method: "POST", json: { token } }).then(
      () => setState("done"),
      (err) => {
        setMessage(err instanceof Error ? err.message : "Couldn't confirm the email.");
        setState("failed");
      },
    );
  }, []);

  return (
    <AuthFrame
      title={state === "done" ? "Email confirmed" : state === "failed" ? "Link didn't work" : "Confirming your email"}
      intro={state === "done" ? "Thanks. This address is now confirmed for your account." : state === "failed" ? "Nothing was changed." : "One moment."}
      footer={<p><Link href="/" className={authLink}>Open your journal</Link></p>}
    >
      {state === "failed" && <Notice tone="loss">{message}</Notice>}
    </AuthFrame>
  );
}
