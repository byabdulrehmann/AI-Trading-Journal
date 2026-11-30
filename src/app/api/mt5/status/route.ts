import { json } from "@/lib/server/http";
import { requireUser } from "@/lib/server/auth";
import { listConnections } from "@/lib/server/repo/mt5";

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return json({ connections: await listConnections(user.id) });
}
