import { requireAdmin } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { MAX_ID, adminActivity } from "@/lib/server/repo/audit";

/** Administrators only: who changed how the site runs, and when. `?before=<id>` for older entries. */
export async function GET(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const before = Number(new URL(req.url).searchParams.get("before"));
  return json(await adminActivity(Number.isInteger(before) && before > 0 && before <= MAX_ID ? before : undefined));
}
