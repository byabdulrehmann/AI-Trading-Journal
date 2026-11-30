import { rateLimited, requireUser, sendVerification } from "@/lib/server/auth";
import { fail, json } from "@/lib/server/http";

/** Sends the signed-in account a fresh confirmation link. A few a quarter-hour, so it can't be used to flood an inbox. */
export async function POST() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (user.emailVerified) return json({ ok: true, alreadyVerified: true });
  if (await rateLimited(`verify-send:${user.id}`, 3)) return fail("A link was sent a moment ago. Check your inbox and spam folder, or try again in 15 minutes.", 429);
  if (!(await sendVerification(user))) return fail("Couldn't send the email just now. Try again in a few minutes.", 502);
  return json({ ok: true });
}
