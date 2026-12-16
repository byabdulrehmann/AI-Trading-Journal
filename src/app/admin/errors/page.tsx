import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminErrors() {
  await adminOnly();
  return <AdminView slug="errors" />;
}
