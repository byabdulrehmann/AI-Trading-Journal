import { requireUser } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { voiceStatus } from "@/lib/server/voice";

/** Whether this account hears the coach's own voice; administrators also get what's set up. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return json(await voiceStatus(user));
}
