import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminMarketData() {
  await adminOnly();
  return <AdminView slug="market-data" />;
}
