import { redirect } from "next/navigation";
import { adminOnly } from "./gate";

// Blocks on the admin check like the layout: the layout's opt-out doesn't cover moving between admin pages.
export const instant = false;

export default async function AdminHome() {
  await adminOnly();
  redirect("/admin/status");
}
