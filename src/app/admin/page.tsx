import { redirect } from "next/navigation";
import { adminOnly } from "./gate";

export default async function AdminHome() {
  await adminOnly();
  redirect("/admin/status");
}
