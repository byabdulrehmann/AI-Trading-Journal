import { adminOnly } from "./gate";

// Waits for the check on purpose: nothing of the portal may show before it, not even a loading frame.
export const instant = false;

/** The admin portal. Anyone but an administrator gets "page not found"; each page checks too (see gate.ts). */
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  await adminOnly();
  return children;
}
