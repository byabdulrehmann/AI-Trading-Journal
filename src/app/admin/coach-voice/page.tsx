import { adminOnly } from "../gate";
import { AdminView } from "../views";

export default async function AdminCoachVoice() {
  await adminOnly();
  return <AdminView slug="coach-voice" />;
}
