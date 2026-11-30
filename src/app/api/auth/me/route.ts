import { currentUser, signupOpen, userCount } from "@/lib/server/auth";
import { json } from "@/lib/server/http";

/** Tells the sign-in pages who is signed in, whether any account exists yet and whether new ones are allowed. Public, and reveals only that. */
export async function GET() {
  const user = await currentUser();
  const hasUsers = await userCount() > 0;
  return json({ user, hasUsers, signupOpen: await signupOpen() });
}
