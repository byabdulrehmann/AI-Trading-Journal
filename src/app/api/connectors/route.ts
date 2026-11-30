import { z } from "zod";
import { rateLimited, requireUser } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { createToken, listTokens } from "@/lib/server/mt5/connector";

/** The signed-in user's live connector tokens: names and dates only, never a token. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return json({ tokens: await listTokens(user.id) });
}

/** A new token, returned this once. */
export async function POST(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (await rateLimited(`connector-token:${user.id}`, 10)) return fail("Too many new tokens. Try again in 15 minutes.", 429);
  const data = await body(req, z.object({ label: z.string().trim().max(60).default("") }));
  if (data instanceof Response) return data;
  const made = await createToken(user.id, data.label);
  if (!made) return fail("This account already has 10 connector tokens. Revoke one you no longer use first.", 422);
  return json({ id: made.id, token: made.token }, 201);
}
