import { requireAdmin } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { listErrors } from "@/lib/server/errors";

/** Administrators only: server errors grouped by kind, open ones first. */
export async function GET() {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  return json(await listErrors());
}
