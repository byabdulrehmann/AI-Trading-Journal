import { z } from "zod";
import { connection } from "next/server";
import { clientKey } from "@/lib/server/client-key";
import { authenticate, clearRateLimit, emailTag, endSession, rateCount, rateLimited, startSession } from "@/lib/server/auth";
import { audit } from "@/lib/server/repo/audit";
import { emails, notify } from "@/lib/server/email";
import { body, fail, json } from "@/lib/server/http";

const Body = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) });

export async function POST(req: Request) {
  await connection();
  const data = await body(req, Body);
  if (data instanceof Response) return data;
  const client = await clientKey();
  const key = `login:${client}:${data.email}`;
  // Per address and email, and a wider ceiling on failures per address, so trying many emails is limited too.
  const failures = `login-failed:${client}`;
  if (await rateLimited(key) || await rateCount(failures) >= 30) return fail("Too many attempts. Try again in 15 minutes.", 429);
  const user = await authenticate(data.email, data.password);
  if (!user) {
    await rateLimited(failures, 30);
    await audit(null, "login.failed", undefined, undefined, { email: emailTag(data.email) });
    return fail("Wrong email or password.", 401);
  }
  // Only reached with the right password, so saying so reveals nothing a guesser could use.
  if (user.suspended) return fail("This account is suspended. Contact support to find out why.", 403);
  await clearRateLimit(key);
  // Whoever this browser was signed in as before is signed out first: one person per browser session.
  await endSession();
  const session = await startSession(user.id);
  await audit(user.id, "login.succeeded");
  if (session.newBrowser) await notify(emails.newSignIn(user.email, new Date().toISOString().slice(0, 16).replace("T", " "), session.browser));
  return json({ user });
}
