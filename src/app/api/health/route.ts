import { connection } from "next/server";
import { one } from "@/lib/server/db";

/** For the host's health checks and uptime monitors: 200 when the server can reach its database, 503 when it can't. */
export async function GET() {
  await connection();
  try {
    await one("SELECT 1");
    return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
