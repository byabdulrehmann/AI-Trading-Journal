import { connection } from "next/server";
import { z } from "zod";
import { rateLimited, verifyEmail } from "@/lib/server/auth";
import { clientKey } from "@/lib/server/client-key";
import { body, fail, json } from "@/lib/server/http";

/** The link in the confirmation email lands on /verify-email, which posts its token here. Works signed out. */
export async function POST(req: Request) {
  await connection();
  if (await rateLimited(`verify:${await clientKey()}`, 20)) return fail("Too many attempts. Try again in 15 minutes.", 429);
  const data = await body(req, z.object({ token: z.string().max(200) }));
  if (data instanceof Response) return data;
  if (!(await verifyEmail(data.token))) return fail("This link has expired or was already used. Send a new one from Settings.", 400);
  return json({ ok: true });
}
