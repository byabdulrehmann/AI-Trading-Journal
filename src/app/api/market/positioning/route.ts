import { requireUser } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { PAIRS, positioning, refreshCot } from "@/lib/server/market/cot";
import { refreshEcb } from "@/lib/server/market/ecb";
import { refreshDbnomics } from "@/lib/server/market/dbnomics";
import { refreshFred } from "@/lib/server/market/fred";
import { refreshPrices } from "@/lib/server/market/prices";
import { refreshCalendar } from "@/lib/server/news";

/** The scorecard: the CFTC's weekly positioning and, with a FRED key, macro readings, each fetched when due. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  refreshPrices(PAIRS); // in the background: the page asks again while it reads
  await Promise.all([refreshCot(), refreshFred(), refreshDbnomics(), refreshEcb(), refreshCalendar()]);
  return json(await positioning(user.id));
}
