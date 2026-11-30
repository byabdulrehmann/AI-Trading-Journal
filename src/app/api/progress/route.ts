import { requireUser } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { progressOverview } from "@/lib/server/progress";

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return json(await progressOverview(user.id));
}
