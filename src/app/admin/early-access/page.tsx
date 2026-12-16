import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminEarlyAccess() {
  await adminOnly();
  return <AdminView slug="early-access" />;
}
