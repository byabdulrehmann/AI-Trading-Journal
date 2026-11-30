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
};
