import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, guarded as test, PASSWORD, uniqueEmail } from "./helpers";

/** The server writes account emails here instead of sending them (APP_OUTBOX_DIR in playwright.config.ts). */
const OUTBOX = path.join(process.env.E2E_DATA_DIR!, "outbox");
type Sent = { to: string; subject: string; text: string };
const mail = (to: string): Sent[] =>
  existsSync(OUTBOX) ? readdirSync(OUTBOX).sort().map((f) => JSON.parse(readFileSync(path.join(OUTBOX, f), "utf8")) as Sent).filter((m) => m.to === to) : [];
/** The newest email to `to` whose subject matches, once it has arrived. */
async function newest(to: string, subject: RegExp): Promise<Sent> {
  await expect.poll(() => mail(to).filter((m) => subject.test(m.subject)).length, { timeout: 15_000 }).toBeGreaterThan(0);
  return mail(to).filter((m) => subject.test(m.subject)).at(-1)!;
}
const linkIn = (m: Sent) => /http:\/\/localhost:3107\/[a-z-]+#[A-Za-z0-9_-]+/.exec(m.text)![0];

// One account for every flow: sign-ups are rate limited, and the suite already makes several.
test("an account's emails: confirm the address, reset by link, a new-browser alert, then delete the account", async ({ page, browser, guard }) => {
  guard.allow(/status of (400|401)/);
  const email = uniqueEmail("mail");
  expect((await page.request.post("/api/auth/signup", { data: { email, password: PASSWORD, name: "Mail" } })).status()).toBe(201);

  // Confirming: Settings says it isn't, the emailed link confirms it once, and the token leaves the address bar.
  await page.goto("/settings#profile");
  await expect(page.getByTestId("email-status").getByText("Not confirmed")).toBeVisible();
  const confirm = linkIn(await newest(email, /Confirm your email/));
  await page.goto(confirm);
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
  expect(page.url()).not.toContain("#");
  // From another page: going to the same page with only a new #hash wouldn't load it again.
  await page.goto("about:blank");
  await page.goto(confirm);
  await expect(page.getByRole("heading", { name: "Link didn't work" })).toBeVisible();
  await page.goto("/settings#profile");
  await expect(page.getByTestId("email-status").getByText("Confirmed")).toBeVisible();

  // Forgot password: the page never says whether the address has an account.
  await page.context().clearCookies();
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const reset = linkIn(await newest(email, /Reset your/));
  expect(reset).toContain("/reset-password#");
  await page.goto(reset);
  await page.getByLabel("New password", { exact: true }).fill("a brand new passphrase");
  await page.getByLabel("Repeat new password").fill("a brand new passphrase");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/localhost:3107\/$/);
  await newest(email, /password was changed/);
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD } })).status()).toBe(401);
  // Used once, so the link is dead now.
  const again = await page.request.post("/api/auth/reset-link", { data: { token: reset.split("#")[1], password: "yet another passphrase" } });
  expect(again.status()).toBe(400);

  // A browser this account hasn't used gets an alert; signing in again from it doesn't.
  const alerts = () => mail(email).filter((m) => /New sign-in/.test(m.subject)).length;
  const before = alerts();
  const other = await browser.newContext({ baseURL: "http://localhost:3107", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0" });
  expect((await other.request.post("/api/auth/login", { data: { email, password: "a brand new passphrase" } })).status()).toBe(200);
  await expect.poll(alerts).toBe(before + 1);
  expect((await newest(email, /New sign-in/)).text).toContain("Firefox on Linux");
  await other.request.post("/api/auth/logout");
  expect((await other.request.post("/api/auth/login", { data: { email, password: "a brand new passphrase" } })).status()).toBe(200);
  // Sign-in sends its alert before answering, so a second one would already be here.
  expect(alerts()).toBe(before + 1);
  await other.close();

  // Deleting: the wrong password changes nothing; the right one closes the account and signs it out.
  await page.goto("/settings#data");
  page.on("dialog", (d) => void d.accept());
  await page.getByLabel("Your password").fill("not my password");
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(page.getByText("That password isn't right.")).toBeVisible();
  await page.getByLabel("Your password").fill("a brand new passphrase");
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await newest(email, /account was deleted/);
  expect((await page.request.post("/api/auth/login", { data: { email, password: "a brand new passphrase" } })).status()).toBe(401);
});

test("sign-up links the terms and privacy policy, and the legal pages say plainly they are placeholders", async ({ page }) => {
  await page.goto("/signup");
  await expect(page.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
  await expect(page.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
  for (const [href, title] of [["/terms", "Terms of service"], ["/privacy", "Privacy policy"], ["/cookies", "Cookie policy"]]) {
    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByText("This page is a placeholder.")).toBeVisible();
  }
});
