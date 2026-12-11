import { OWNER_EMAIL, PASSWORD, expect, signUp, test } from "./helpers";

// The way in from the website is always the sign-in form, and the journal opens only after signing in.

test("the website's header has one way in, Experience Jarvis, and it goes to sign-in", async ({ page }) => {
  await page.goto("/home");
  const header = page.getByRole("banner");
  await expect(header.getByRole("link", { name: /^Experience / })).toHaveAttribute("href", "/login");
  await expect(header.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  await expect(header.getByRole("link", { name: "Sign up" })).toHaveCount(0);
});

test("a browser that's still signed in gets the sign-in form, and signing in as someone else opens their journal, not the last one's", async ({ page }) => {
  // The fixture signed this browser in as the owner; sign-in still shows its form instead of skipping to the journal.
  await page.goto("/login");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
  await page.goto("/signup");
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

  // Someone else's account, then signing in to it through the form on this same browser.
  const other = await signUp(page, "Second person");
  await page.goto("/login");
  await page.getByLabel("Email").fill(other.email);
  await page.getByLabel("Password").fill(other.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await (await page.request.get("/api/auth/me")).json()).user.email).toBe(other.email);

  // And back to the owner the same way: each sign-in replaces the browser's session.
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER_EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await (await page.request.get("/api/auth/me")).json()).user.email).toBe(OWNER_EMAIL);
});

test("without an account the journal doesn't open: pages go to sign-in and data answers 401", async ({ browser, baseURL }) => {
  const stranger = await browser.newContext({ baseURL });
  const page = await stranger.newPage();
  for (const path of ["/", "/journal", "/analytics", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
  expect((await page.request.get("/api/trades")).status()).toBe(401);
  // A made-up session cookie is no account either.
  await stranger.addCookies([{ name: "jarvis_session", value: "not-a-real-session", url: baseURL! }]);
  expect((await page.request.get("/api/trades")).status()).toBe(401);
  await stranger.close();
});
