import { writeFileSync } from "node:fs";
import { expect, linkIn, newest, guarded as test, OWNER_EMAIL as email, PASSWORD, TWO_STEP_FILE } from "./helpers";
import { hotp } from "../src/lib/server/totp";

test("first-time setup creates an account, then sign out, wrong password and sign in", async ({ page, guard }) => {
  guard.allow(/status of 40[0139]/, /status of 422/);

  await page.goto("/");
  // An empty installation has nobody to sign in as, so sign-in sends you on to create the first account.
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

  await page.getByLabel("Name (optional)").fill("Owner");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Repeat password").fill("something else entirely");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("These passwords don't match.")).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);

  await page.getByLabel("Password", { exact: true }).fill("short");
  await page.getByLabel("Repeat password").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Use at least 10 characters")).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  // The recovery code shows once, before the journal opens.
  await expect(page.getByLabel("Recovery code")).toHaveText(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  await page.getByRole("button", { name: "I've saved it, continue" }).click();
  await expect(page).toHaveURL(/localhost:3107\/$/);
  await expect(page.locator("aside").getByText("Owner", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start your journal" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Forgot your password?" })).toBeVisible();

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("not the right password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Wrong email or password.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/journal");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/localhost:3107\/$/);
  await expect(page.locator("aside").getByText("Owner", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.locator("aside").getByText("Owner", { exact: true })).toBeVisible();

  // An address in ADMIN_EMAILS is an administrator only once its email is confirmed, and only with two-step sign-in.
  const me = async () => ((await (await page.request.get("/api/auth/me")).json()) as { user: { isAdmin: boolean; twoStep: string | null } }).user;
  expect(await me()).toMatchObject({ isAdmin: false, twoStep: null });
  await page.goto(linkIn(await newest(email, /Confirm your email/)));
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
  expect(await me()).toMatchObject({ isAdmin: false, twoStep: "setup" });
  expect((await page.request.get("/api/admin/status")).status()).toBe(403);

  // The portal sends the administrator to set up an authenticator app first.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/two-step$/);
  await page.getByRole("button", { name: "Set up the app" }).click();
  const secret = (await page.getByTestId("setup-key").textContent())!.replace(/\s/g, "");
  // The QR code is an image made on the server, and it has actually loaded (a broken image has no width).
  const qr = page.getByTestId("setup-qr");
  await expect(qr).toHaveAttribute("src", /^data:image\/gif;base64,/);
  expect(await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(100);
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  const code = page.getByLabel("6-digit code from the app");
  await code.fill(hotp(secret, Math.floor(Date.now() / 30000) + 5));
  await page.getByRole("button", { name: "Turn it on" }).click();
  await expect(page.getByText(/That code didn't match/)).toBeVisible();
  expect(await me()).toMatchObject({ isAdmin: false, twoStep: "setup" });
  await code.fill(hotp(secret, Math.floor(Date.now() / 30000)));
  await page.getByRole("button", { name: "Turn it on" }).click();
  const codeList = page.getByTestId("backup-codes").locator("output span");
  await expect(codeList).toHaveCount(10); // allTextContents() reads at once and doesn't wait for the reply
  const backupCodes = await codeList.allTextContents();
  expect(backupCodes).toHaveLength(10);
  expect(new Set(backupCodes).size).toBe(10);
  // The other tests pass the check the same way, with this secret (see asAdmin in helpers.ts).
  writeFileSync(TWO_STEP_FILE(), JSON.stringify({ secret, backupCodes }));
  await page.getByRole("button", { name: "I've saved them, open Admin" }).click();
  await expect(page).toHaveURL(/\/admin\/status$/);
  expect(await me()).toMatchObject({ isAdmin: true, twoStep: null });
});
