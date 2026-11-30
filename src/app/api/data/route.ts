import { z } from "zod";
import { body, json } from "@/lib/server/http";
import { requireUser } from "@/lib/server/auth";
import { deleteAllData, exportAll } from "@/lib/server/repo/journal";

/** Full JSON export of everything Jarvis stores. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return new Response(JSON.stringify(await exportAll(user.id), null, 2), {
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="jarvis-export-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
}

/** Permanently deletes all local data. Requires the literal word DELETE. */
export async function DELETE(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const data = await body(req, z.object({ confirm: z.literal("DELETE") }));
  if (data instanceof Response) return data;
  await deleteAllData(user.id);
  return json({ ok: true });
}
