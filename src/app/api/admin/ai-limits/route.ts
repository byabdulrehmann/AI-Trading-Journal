import { z } from "zod";
import { requireAdmin } from "@/lib/server/auth";
import { body, json } from "@/lib/server/http";
import { audit } from "@/lib/server/repo/audit";
import { setLimits } from "@/lib/server/ai/usage";

const count = (max: number) => z.number().int("Use a whole number.").min(1, "At least 1.").max(max, `At most ${max.toLocaleString("en-US")}.`);

/** Sets how many AI Coach messages each account may send on the shared key. Accounts with their own key aren't limited. */
export async function PUT(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const data = await body(req, z.object({ perMinute: count(1_000), perDay: count(100_000) }).refine((l) => l.perDay >= l.perMinute, { message: "A day's limit can't be lower than a minute's.", path: ["perDay"] }));
  if (data instanceof Response) return data;
  await setLimits(data);
  await audit(user.id, "admin.ai_limits_set", undefined, undefined, data);
  return json(data);
}
