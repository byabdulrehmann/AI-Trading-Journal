import { connection } from "next/server";
import { z } from "zod";
import { Credentials, rateLimited, resetWithEmailToken, startSession } from "@/lib/server/auth";
import { clientKey } from "@/lib/server/client-key";
import { body, fail, json } from "@/lib/server/http";

/** The reset link lands on /reset-password, which posts its token and the new password here. */
export async function POST(req: Request) {
  await connection();
  if (await rateLimited(`reset-link:${await clientKey()}`)) return fail("Too many attempts. Try again in 15 minutes.", 429);
  const data = await body(req, z.object({ token: z.string().max(200), password: Credentials.shape.password }));
  if (data instanceof Response) return data;
  const user = await resetWithEmailToken(data.token, data.password);
  if (!user) return fail("This link has expired or was already used. Ask for a new one.", 400);
  await startSession(user.id);
  return json({ ok: true });
}
