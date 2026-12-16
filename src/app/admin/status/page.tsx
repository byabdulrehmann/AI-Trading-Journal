import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminStatus() {
  await adminOnly();
  return <AdminView slug="status" />;
}
