import { requireUser } from "@/lib/server/auth";
import { fail, idParam, json } from "@/lib/server/http";
import { revokeToken } from "@/lib/server/mt5/connector";

/** Revokes a token: the connector using it is refused from its next report. */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/connectors/[id]">) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const id = idParam((await ctx.params).id);
  if (!id || !(await revokeToken(user.id, id))) return fail("Token not found.", 404);
  return json({ ok: true });
}
