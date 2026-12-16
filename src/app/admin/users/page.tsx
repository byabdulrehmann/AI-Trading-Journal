import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminUsers() {
  await adminOnly();
  return <AdminView slug="users" />;
}
