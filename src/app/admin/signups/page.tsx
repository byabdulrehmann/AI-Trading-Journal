import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminSignups() {
  await adminOnly();
  return <AdminView slug="signups" />;
}
