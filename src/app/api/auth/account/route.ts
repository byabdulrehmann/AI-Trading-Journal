import { z } from "zod";
import { deleteAccount, endSession, rateLimited, requireUser } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";

/** Closes the account for good: every trade, note, file and setting, then the sign-in itself. Needs the password. */
export async function DELETE(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (await rateLimited(`delete-account:${user.id}`, 5)) return fail("Too many attempts. Try again in 15 minutes.", 429);
  const data = await body(req, z.object({ password: z.string().max(200) }));
  if (data instanceof Response) return data;
  if (!(await deleteAccount(user.id, data.password))) return fail("That password isn't right.", 401);
  await endSession();
  return json({ ok: true });
}
