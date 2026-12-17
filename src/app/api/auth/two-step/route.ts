import { z } from "zod";
import { requireUser } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { backupCodesLeft, disable, finishSetup, mayUseTwoStep, startSetup, verify, type CheckResult } from "@/lib/server/two-step";

/** Two-step sign-in, for administrators only: where this session stands. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (!mayUseTwoStep(user)) return fail("Only administrators use two-step sign-in.", 403);
  return json({ state: user.twoStep ?? "passed", backupCodesLeft: user.isAdmin ? await backupCodesLeft(user.id) : null });
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("enable"), code: z.string().trim().min(1).max(40) }),
  z.object({ action: z.literal("verify"), code: z.string().trim().min(1).max(40) }),
]);

const reply = (r: CheckResult) => (r.ok ? json(r) : fail(r.error, r.status));

/** start: a new secret for the app. enable: the first code, which turns it on. verify: a code, or a backup code. */
export async function POST(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (!mayUseTwoStep(user)) return fail("Only administrators use two-step sign-in.", 403);
  const data = await body(req, Action);
  if (data instanceof Response) return data;
  if (data.action === "start") return (await startSetup(user).then((s) => (s ? json(s) : fail("Two-step sign-in is already on.", 409))));
  return reply(data.action === "enable" ? await finishSetup(user, data.code) : await verify(user, data.code));
}

/** Turns it off, to move to a new phone. Needs the password, from a session that passed. */
export async function DELETE(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (!mayUseTwoStep(user)) return fail("Only administrators use two-step sign-in.", 403);
  const data = await body(req, z.object({ password: z.string().min(1).max(200) }));
  if (data instanceof Response) return data;
  return reply(await disable(user, data.password));
}
