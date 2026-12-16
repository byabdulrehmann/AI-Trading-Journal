import "server-only";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BRAND } from "@/lib/brand";

/**
 * Email to account holders. Production sends through Resend (RESEND_API_KEY, from EMAIL_FROM). Without a key,
 * tests write each email as JSON into APP_OUTBOX_DIR and development prints it to the server console.
 * Plain text only: nothing in an email is a user's HTML.
 */

export interface Email {
  to: string;
  subject: string;
  text: string;
}

/** An absolute link into the app. From SITE_URL, never the request's Host header, so a link can't be pointed elsewhere. */
export const appLink = (pathAndHash: string) => new URL(pathAndHash, process.env.SITE_URL || "http://localhost:3100").toString();

/** What production needs to send email. Checked at startup. */
export function checkEmailConfig() {
  if (process.env.NODE_ENV !== "production") return;
  const missing = [
    !process.env.SITE_URL && "SITE_URL",
    !process.env.RESEND_API_KEY && !process.env.APP_OUTBOX_DIR && "RESEND_API_KEY",
    process.env.RESEND_API_KEY && !process.env.EMAIL_FROM && "EMAIL_FROM",
  ].filter(Boolean);
  if (missing.length) throw new Error(`${missing.join(", ")} not set. Production sends account emails.`);
}

export async function sendEmail(email: Email): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (key) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [email.to], subject: email.subject, text: email.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`The email service answered ${res.status}.`);
    return;
  }
  const outbox = process.env.APP_OUTBOX_DIR;
  if (outbox) {
    mkdirSync(outbox, { recursive: true });
    writeFileSync(path.join(/*turbopackIgnore: true*/ outbox, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(email));
  } else if (process.env.NODE_ENV === "production") {
    throw new Error("RESEND_API_KEY is not set.");
  } else {
    console.info(`[email] to ${email.to}: ${email.subject}\n${email.text}`);
  }
}

/** Sends without failing the request it belongs to: a lost alert is logged, never shown as an error to the user. */
export async function notify(email: Email): Promise<boolean> {
  try {
    await sendEmail(email);
    return true;
  } catch (err) {
    console.error("[email] not sent:", email.subject, err instanceof Error ? err.message : err);
    return false;
  }
}

const sign = `\n\n${BRAND}`;

export const emails = {
  verify: (to: string, link: string): Email => ({
    to,
    subject: `Confirm your email for ${BRAND}`,
    text: `Confirm this is your email address by opening the link below. It works once and expires in 24 hours.\n\n${link}\n\nIf you didn't create a ${BRAND} account, ignore this email.${sign}`,
  }),
  reset: (to: string, link: string): Email => ({
    to,
    subject: `Reset your ${BRAND} password`,
    text: `Someone asked to reset the password for this account. To choose a new password, open the link below. It works once and expires in 1 hour.\n\n${link}\n\nIf it wasn't you, ignore this email: your password stays as it is.${sign}`,
  }),
  passwordChanged: (to: string): Email => ({
    to,
    subject: `Your ${BRAND} password was changed`,
    text: `The password for this account was just changed, and every browser was signed out.\n\nIf it wasn't you, reset your password now from the sign-in page, and check your recovery code in Settings.${sign}`,
  }),
  newSignIn: (to: string, when: string, browser: string): Email => ({
    to,
    subject: `New sign-in to ${BRAND}`,
    text: `Your account was just signed in to from a browser it hadn't used recently.\n\nWhen: ${when} (UTC)\nBrowser: ${browser}\n\nIf this was you, there's nothing to do. If not, change your password now and sign out other browsers in Settings.${sign}`,
  }),
  accountDeleted: (to: string): Email => ({
    to,
    subject: `Your ${BRAND} account was deleted`,
    text: `Your account and everything in it were permanently deleted, as you asked. This can't be undone.${sign}`,
  }),
  accountDeletedByAdmin: (to: string): Email => ({
    to,
    subject: `Your ${BRAND} account was deleted`,
    text: `An administrator permanently deleted your account and everything in it. This can't be undone. If you think this was a mistake, reply to this email.${sign}`,
  }),
  aiBudget: (to: string, spent: number, budget: number, level: number): Email => ({
    to,
    subject: level >= 1 ? `${BRAND}: the shared AI key is paused: this month's budget is used` : `${BRAND}: the shared AI key has used ${Math.round(level * 100)}% of this month's budget`,
    text: [
      `Estimated spend on the shared Anthropic key this month: $${spent.toFixed(2)} of a $${budget.toFixed(2)} budget.`,
      level >= 1
        ? "The shared key is paused for everyone on it, administrators included, until next month. Raise the budget under Settings, AI cost, to restart it now. Accounts with their own key, and the free providers, keep working."
        : "At 100% the shared key pauses until next month. To spend less, stop sharing the key, or lower the message limits under Settings, AI cost.",
      "",
      `See who and what drives it under Settings, AI cost: ${appLink("/settings#ai-cost")}`,
    ].join("\n") + sign,
  }),
  newErrors: (to: string, groups: { kind: string; route: string; name: string; message: string; count: number; isNew: boolean }[]): Email => ({
    to,
    subject: `${BRAND}: ${groups.length} error${groups.length === 1 ? "" : "s"} to look at`,
    text: [
      ...groups.map((g) => `- ${g.isNew ? "New" : `Now ${g.count.toLocaleString("en-US")} times`}: ${g.name} on ${g.route}${g.kind === "browser" ? " (in the browser)" : ""}\n  ${g.message.slice(0, 200)}`),
      "",
      `See them all, and mark them fixed, under Settings, Errors: ${appLink("/settings#errors")}`,
    ].join("\n") + sign,
  }),
  statusChanged: (to: string, broken: { label: string; detail: string }[], recovered: { label: string }[]): Email => ({
    to,
    subject: broken.length ? `${BRAND}: ${broken.map((c) => c.label).join(", ")} not working` : `${BRAND}: ${recovered.map((c) => c.label).join(", ")} working again`,
    text: [
      ...(broken.length ? ["Not working:", ...broken.map((c) => `- ${c.label}: ${c.detail}`), ""] : []),
      ...(recovered.length ? ["Working again:", ...recovered.map((c) => `- ${c.label}`), ""] : []),
      `See every check under Settings, System status: ${appLink("/settings#status")}`,
    ].join("\n") + sign,
  }),
};
