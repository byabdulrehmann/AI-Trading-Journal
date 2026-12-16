import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminAiCost() {
  await adminOnly();
  return <AdminView slug="ai-cost" />;
}
