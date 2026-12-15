import { requireAdmin } from "@/lib/server/auth";
import { listUsers } from "@/lib/server/admin-users";
import { json } from "@/lib/server/http";

/** Administrators only: accounts and how much each is used, never journal contents. ?q= filters, ?offset= pages. */
export async function GET(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const params = new URL(req.url).searchParams;
  const offset = Math.max(0, Math.min(1e6, Number.parseInt(params.get("offset") ?? "0", 10) || 0));
  return json(await listUsers((params.get("q") ?? "").slice(0, 200), offset));
}
