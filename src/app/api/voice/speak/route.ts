import { z } from "zod";
import { rateLimited, requireUser } from "@/lib/server/auth";
import { body, fail } from "@/lib/server/http";
import { MAX_SPEAK_CHARS, speak } from "@/lib/server/voice";

/**
 * A coach reply in the coach's own voice, as audio/wav. Synthesis costs real compute, so each account gets 60 replies a
 * quarter hour; past that, or with no voice set up, the chat reads aloud with the browser's own voice instead.
 */
export async function POST(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const data = await body(req, z.object({ text: z.string().trim().min(1).max(MAX_SPEAK_CHARS * 4) }));
  if (data instanceof Response) return data;
  if (await rateLimited(`voice:${user.id}`, 60)) return fail("The coach's voice is resting for a few minutes. Replies are read with your browser's voice meanwhile.", 429);
  const r = await speak(user, data.text.slice(0, MAX_SPEAK_CHARS));
  if (!r.ok) return fail(r.reason, r.status);
  return new Response(r.audio.body, { headers: { "content-type": "audio/wav", "cache-control": "no-store", "x-voice": "synthetic" } });
}
