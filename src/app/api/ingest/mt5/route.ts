import { connection } from "next/server";
import { rateLimited } from "@/lib/server/auth";
import { body, fail, json } from "@/lib/server/http";
import { ingest, tokenOwner } from "@/lib/server/mt5/connector";
import { IngestBody } from "@/lib/server/mt5/payload";

/**
 * The MT5 connector posts here every minute, with `Authorization: Bearer <token>`. No cookie and no MT5 password:
 * the token says whose journal it is, and only that user's accounts are touched.
 */
export async function POST(req: Request) {
  await connection();
  const token = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  const owner = await tokenOwner(token);
  if (!owner) return fail("This connector token isn't valid. Make a new one under Accounts, and paste it into the connector.", 401);
  // A report a minute plus history batches on first start: 300 a quarter hour leaves room and stops a runaway loop.
  if (await rateLimited(`ingest:${owner.tokenId}`, 300)) return fail("Too many reports from this connector. It will be accepted again shortly.", 429);
  const data = await body(req, IngestBody);
  if (data instanceof Response) return data;
  const r = await ingest(owner.userId, owner.tokenId, data);
  return json({ ok: true, accountId: r.accountId, dealsNew: r.dealsNew, tradesCreated: r.tradesCreated, tradesUpdated: r.tradesUpdated, barsKept: r.barsKept, note: r.note });
}
