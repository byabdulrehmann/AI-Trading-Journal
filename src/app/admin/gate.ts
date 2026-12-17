import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/server/auth";

/**
 * Every admin page calls this before it returns anything. Next renders a layout and its page at the same time, so a
 * check in the layout alone still lets the page send its code to whoever asked; here nothing of it goes out to a
 * non-admin. The admin APIs check again on their own (requireAdmin): this guards the pages, they guard the data.
 */
export async function adminOnly() {
  const user = await currentUser();
  // An administrator whose session hasn't passed the authenticator check: the check first, then the portal.
  if (user?.twoStep) redirect("/two-step");
  if (!user?.isAdmin) notFound();
}
