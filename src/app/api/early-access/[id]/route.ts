import { requireAdmin } from "@/lib/server/auth";
import { deleteEarlyAccess } from "@/lib/server/early-access";
import { fail, idParam, json } from "@/lib/server/http";
import { audit } from "@/lib/server/repo/audit";

export async function DELETE(_req: Request, ctx: RouteContext<"/api/early-access/[id]">) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const id = idParam((await ctx.params).id);
  if (!id || !(await deleteEarlyAccess(id))) return fail("Request not found.", 404);
  await audit(user.id, "admin.early_access_deleted", "early_access", id);
  return json({ ok: true });
}
