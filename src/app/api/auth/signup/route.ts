import { clientKey } from "@/lib/server/client-key";
import { createUser, Credentials, endSession, issueRecoveryCode, rateLimited, sendVerification, signupOpen, startSession } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { ensureDefaultAccount } from "@/lib/server/repo/journal";
import { updateSettings } from "@/lib/server/repo/settings";
import { isValidZone } from "@/lib/domain/zone";
import { connection } from "next/server";
import { z } from "zod";

/** Open to anyone unless an administrator closed it: each account gets its own private journal. */
export async function POST(req: Request) {
  await connection();
  if (await rateLimited(`signup:${await clientKey()}`)) return fail("Too many attempts. Try again in 15 minutes.", 429);
  // The browser's zone, so days and hours on the server match the screen from the first trade. An unknown one is dropped.
  const data = await body(req, Credentials.extend({ timeZone: z.string().max(64).optional() }));
  if (data instanceof Response) return data;
  if (!await signupOpen()) return fail("New accounts aren't open right now.", 403);
  const user = await createUser(data.email, data.password, data.name);
  if (user === "taken") return fail("Couldn't create that account. Try signing in instead.", 409);
  await ensureDefaultAccount(user.id);
  if (data.timeZone && isValidZone(data.timeZone)) await updateSettings(user.id, { timeZone: data.timeZone });
  const recoveryCode = await issueRecoveryCode(user.id);
  // A browser still signed in as someone else is signed out of that account first.
  await endSession();
  await startSession(user.id);
  const emailSent = await sendVerification(user);
  // The recovery code is in this response only; the page shows it once.
  return json({ user, recoveryCode, emailSent }, 201);
}
