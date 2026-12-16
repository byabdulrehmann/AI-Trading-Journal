import { z } from "zod";
import { requireAdmin } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { audit } from "@/lib/server/repo/audit";
import { pipelineReport, promptSample, setPromptSamples } from "@/lib/server/ai/trace";

/**
 * Administrators only: what the AI Coach pipeline did over the last 30 days, from its traces. With ?sample=<trace id>,
 * that request's masked prompt, when prompt samples were on.
 */
export async function GET(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const sample = new URL(req.url).searchParams.get("sample");
  if (sample === null) return json(await pipelineReport());
  const id = Number(sample);
  if (!Number.isInteger(id) || id < 1) return fail("Not a trace.", 400);
  const text = await promptSample(id);
  if (text === null) return fail("No prompt sample for this request.", 404);
  await audit(user.id, "admin.ai_prompt_sample_viewed", undefined, undefined, { traceId: id });
  return json({ sample: text });
}

/** Turns prompt samples on or off. Samples are masked, and dropped after 7 days. */
export async function PUT(req: Request) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const data = await body(req, z.object({ promptSamples: z.boolean() }));
  if (data instanceof Response) return data;
  await setPromptSamples(data.promptSamples);
  await audit(user.id, "admin.ai_prompt_samples_set", undefined, undefined, { on: data.promptSamples });
  return json({ promptSamples: data.promptSamples });
}
