import { z } from "zod";
import { requireAdmin } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { setApproved } from "@/lib/server/voice";

/** After hearing a preview: use the voice for every account, or take it back to administrators only. */
export async function POST(req: Request) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const data = await body(req, z.object({ approved: z.boolean() }));
  if (data instanceof Response) return data;
  return (await setApproved(admin, data.approved)) ? json({ ok: true }) : fail("Upload a recording first.", 422);
}
