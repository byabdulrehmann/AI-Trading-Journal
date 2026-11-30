import { after, connection } from "next/server";
import { z } from "zod";
import { Credentials, rateLimited, requestPasswordReset } from "@/lib/server/auth";
import { clientKey } from "@/lib/server/client-key";
import { body, fail, json } from "@/lib/server/http";

/**
 * Emails a reset link if the address has an account. The answer is the same either way, so this can't be used to
 * find out who has an account. Limited per client and per address, so it can't flood an inbox.
 */
export async function POST(req: Request) {
  await connection();
  if (await rateLimited(`forgot:${await clientKey()}`)) return fail("Too many attempts. Try again in 15 minutes.", 429);
  const data = await body(req, z.object({ email: Credentials.shape.email }));
  if (data instanceof Response) return data;
  // After the response, so it takes the same time whether or not the address has an account.
  after(async () => {
    if (!(await rateLimited(`forgot-email:${data.email}`, 3))) await requestPasswordReset(data.email);
  });
  return json({ ok: true });
}
