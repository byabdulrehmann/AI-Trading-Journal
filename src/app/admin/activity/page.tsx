import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminActivity() {
  await adminOnly();
  return <AdminView slug="activity" />;
}
