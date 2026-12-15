import { z } from "zod";
import { requireAdmin } from "@/lib/server/auth";
import { deleteUser, sendReset, setSuspended } from "@/lib/server/admin-users";
import { body, fail, idParam, json } from "@/lib/server/http";

const Action = z.object({ action: z.enum(["suspend", "unsuspend", "send-reset"]) });

export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/users/[id]">) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const id = idParam((await ctx.params).id);
  if (!id) return fail("Account not found.", 404);
  const data = await body(req, Action);
  if (data instanceof Response) return data;
  const done = data.action === "send-reset" ? await sendReset(admin.id, id) : await setSuspended(admin.id, id, data.action === "suspend");
  return done.ok ? json({ ok: true }) : fail(done.error, done.status);
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/admin/users/[id]">) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const id = idParam((await ctx.params).id);
  if (!id) return fail("Account not found.", 404);
  const data = await body(req, z.object({ confirm: z.string().max(200) }));
  if (data instanceof Response) return data;
  const done = await deleteUser(admin.id, id, data.confirm);
  return done.ok ? json({ ok: true }) : fail(done.error, done.status);
}
