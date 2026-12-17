import { adminOnly } from "../gate";
import { AdminView } from "../views";

// Blocks on the admin check like the layout: the layout's opt-out doesn't cover moving between admin pages.
export const instant = false;

export default async function AdminEarlyAccess() {
  await adminOnly();
  return <AdminView slug="early-access" />;
}
