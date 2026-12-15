import { requireAdmin } from "@/lib/server/auth";
import { audit } from "@/lib/server/repo/audit";
import { fail, idParam, json } from "@/lib/server/http";
import { resolveError } from "@/lib/server/errors";

/** Marks a kind of error fixed. If it happens again it comes back as new, and the administrators are emailed. */
export async function PATCH(_req: Request, ctx: RouteContext<"/api/admin/errors/[id]">) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const id = idParam((await ctx.params).id);
  if (!id || !(await resolveError(id))) return fail("That error isn't open.", 404);
  await audit(admin.id, "admin.error_resolved", "error_group", id, {});
  return json({ ok: true });
}
