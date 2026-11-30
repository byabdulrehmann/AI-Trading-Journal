import { json } from "@/lib/server/http";
import { requireUser } from "@/lib/server/auth";
import { withAiKey } from "@/lib/server/ai/key";
import { buildContext } from "@/lib/server/ai/context";
import { resolveActive } from "@/lib/server/ai/registry";
import { getSettings } from "@/lib/server/repo/settings";

/** Preview of exactly what the next Jarvis request would include. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const settings = await getSettings(user.id);
  const ctx = await buildContext(user.id, settings);
  const active = await withAiKey(user.id, () => resolveActive(settings));
  return json({
    provider: active.provider.label,
    external: await withAiKey(user.id, () => active.provider.status().external),
    disclosure: ctx.disclosure,
    sample: { recentTrades: ctx.recentTrades.slice(0, 3), memories: ctx.memories, patterns: ctx.patterns.map((p) => p.title) },
  });
}
