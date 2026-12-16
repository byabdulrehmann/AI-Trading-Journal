import { z } from "zod";
import { requireAdmin } from "@/lib/server/auth";
import { body, json } from "@/lib/server/http";
import { audit } from "@/lib/server/repo/audit";
import { costReport, getBudget, getLimits, setBudget } from "@/lib/server/ai/usage";

/** Administrators only: what the shared Anthropic key cost this month, by day, account and model, and the monthly budget. */
export async function GET() {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  return json({ ...(await costReport()), budgetUsd: await getBudget(), limits: await getLimits(), sharedKey: !!process.env.ANTHROPIC_API_KEY });
}

/** Sets the monthly budget (null removes it). Administrators are emailed at 80% and 100% of it. */
export async function PUT(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const data = await body(req, z.object({ budgetUsd: z.number().positive("Enter an amount above $0.").max(1_000_000, "That's more than $1,000,000.").nullable() }));
  if (data instanceof Response) return data;
  const budgetUsd = data.budgetUsd === null ? null : Math.round(data.budgetUsd * 100) / 100;
  await setBudget(budgetUsd);
  await audit(user.id, "admin.ai_budget_set", undefined, undefined, { budgetUsd });
  return json({ budgetUsd });
}
