import { z } from "zod";
import { rateLimited, requireUser } from "@/lib/server/auth";
import { body, fail } from "@/lib/server/http";
import { pagePattern, recordError } from "@/lib/server/errors";

const Report = z.object({
  name: z.string().max(100),
  message: z.string().max(2000),
  path: z.string().max(2000),
});

/**
 * An error in a signed-in user's browser, sent by the page itself (src/lib/client/report-errors.ts). Signed-in only and
 * rate-limited per account, so nobody can fill the table; the proxy already turns away other sites. Stored like a
 * server error, with only the page's path pattern: never its query string, and nothing else about the user.
 */
export async function POST(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (await rateLimited(`client-errors:${user.id}`, 20, 15 * 60_000)) return fail("Too many error reports from this account for now.", 429);
  const data = await body(req, Report);
  if (data instanceof Response) return data;
  await recordError({ route: pagePattern(data.path), kind: "browser", name: data.name.trim() || "Error", message: data.message });
  return new Response(null, { status: 204 });
}
