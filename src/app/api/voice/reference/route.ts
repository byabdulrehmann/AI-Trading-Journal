import { requireAdmin } from "@/lib/server/auth";
import { fail, json } from "@/lib/server/http";
import { MAX_REFERENCE_BYTES, removeReference, saveReference } from "@/lib/server/voice";

/**
 * The one recording the coach's voice is made from. Administrators only, with the speaker's consent stated: a cloned
 * voice is a person's likeness. It can't be downloaded back; it goes only to the voice service.
 */
export async function PUT(req: Request) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_REFERENCE_BYTES + 64 * 1024) return fail("Recordings can be up to 10 MB.", 413);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return fail("Choose a recording.", 400);
  if (form?.get("consent") !== "yes") return fail("Confirm that this is your own voice, or that the speaker agreed in writing to it being used.", 422);
  const r = await saveReference(admin, new Uint8Array(await file.arrayBuffer()));
  return r.ok ? json({ ok: true }) : fail(r.reason, 422);
}

export async function DELETE() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  await removeReference(admin);
  return json({ ok: true });
}
