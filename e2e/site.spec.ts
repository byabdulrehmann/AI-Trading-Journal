import { asAdmin, expect, guarded, open, test, uniqueEmail } from "./helpers";

// The public website: presentation only. Signed out it shows pages and takes early-access requests, and nothing else.
const PAGES = ["/home", "/platform", "/features", "/about", "/contact"];

// Every test here starts past the entry gate, as a visitor who already came in this session; the gate has its own test.
guarded.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("jarvis-site-entered", "1"));
});

for (const path of PAGES) {
  guarded(`signed out, ${path} loads with no app inside it`, async ({ page }) => {
    const res = await page.goto(path);
    expect(res!.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("aside")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}

guarded("the main nav reaches every site page", async ({ page }) => {
  await page.goto("/about");
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const [name, path] of [["Features", "/features"], ["About", "/about"], ["Contact", "/contact"]]) {
    await nav.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  }
  await nav.getByRole("link", { name: "Jarvis home" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

guarded("sound is off until the visitor turns it on, and the volume follows", async ({ page }) => {
  await page.goto("/about");
  const toggle = page.getByTestId("sound-control").first().getByRole("button");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("volume")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const volume = page.getByTestId("volume").first();
  await volume.fill("0.2");
  await expect(volume).toHaveAttribute("aria-valuetext", "20%");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

guarded("signed out, the site opens nothing private", async ({ page, request }) => {
  expect((await request.get("/api/early-access")).status()).toBe(401);
  expect((await request.delete("/api/early-access/1")).status()).toBe(401);
  for (const path of ["/", "/journal", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
  await page.goto("/home");
  // Sample screens are pictures; no live account figure or trade list is fetched for a visitor.
  const calls: string[] = [];
  page.on("request", (r) => r.url().includes("/api/") && calls.push(r.url()));
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect(calls.filter((u) => !u.endsWith("/api/auth/me"))).toEqual([]);
});

guarded("the early-access form saves a request and says what happens to it", async ({ page }) => {
  await page.goto("/contact");
  await page.getByLabel("Name", { exact: true }).fill("Site visitor");
  await page.getByLabel("Email", { exact: true }).fill(uniqueEmail("visitor"));
  await page.getByRole("button", { name: "Request early access" }).click();
  await expect(page.getByTestId("early-access-sent")).toContainText("No email has been sent");
});

guarded("the early-access API rejects bad input and the hidden trap field", async ({ request, guard }) => {
  guard.allow(/status of 422/);
  expect((await request.post("/api/early-access", { data: { name: "", email: "not-an-email" } })).status()).toBe(422);
  guard.allow(/status of 413/);
  // Bigger than the 8 KB limit: refused by what actually arrives, not by the size the request claims.
  expect((await request.post("/api/early-access", { data: { name: "x".repeat(9_000), email: uniqueEmail("big") } })).status()).toBe(413);
  expect((await request.post("/api/early-access", { data: { name: "Bot", email: uniqueEmail("bot"), website: "http://spam.test" } })).status()).toBe(422);
  // Without JavaScript the form posts plainly and lands back on the page.
  const plain = await request.post("/api/early-access", { form: { name: "No script", email: uniqueEmail("plain") }, maxRedirects: 0 });
  expect(plain.status()).toBe(303);
  expect(plain.headers().location).toContain("/contact/early-access?sent=1");
});

test("the owner reads and deletes early-access requests in the admin portal", async ({ page }) => {
  const email = uniqueEmail("ask");
  expect((await page.request.post("/api/early-access", { data: { name: "Owner check", email } })).status()).toBe(201);
  await asAdmin(page);
  await open(page, "/admin/early-access");
  const list = page.getByTestId("early-access-requests");
  await expect(list).toContainText(email);
  page.once("dialog", (d) => void d.accept());
  await list.getByRole("button", { name: "Delete the request from Owner check" }).click();
  await expect(page.getByText(email)).toHaveCount(0);
});

// Last on purpose: it uses up this run's early-access allowance.
guarded("early-access requests are rate limited", async ({ request }) => {
  let status = 0;
  for (let i = 0; i < 10 && status !== 429; i++) status = (await request.post("/api/early-access", { data: { name: "Flood", email: uniqueEmail("flood") } })).status();
  expect(status).toBe(429);
});

guarded("the cursor follower grows over links, never takes clicks, and stays off touch screens", async ({ page, browser }) => {
  await page.goto("/about");
  const cursor = page.getByTestId("site-cursor");
  await expect(cursor).toHaveCount(1);
  expect(await cursor.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Contact", exact: true });
  const box = (await link.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await expect(cursor).toHaveAttribute("data-state", "link");
  // A click lands on the link underneath, not on the follower.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page).toHaveURL(/\/contact$/);

  const touch = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const phone = await touch.newPage();
  await phone.goto(new URL("/about", page.url()).href);
  await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(phone.getByTestId("site-cursor")).toHaveCount(0);
  await touch.close();
});

guarded("the homepage alternates light and dark sections, and the nav takes the tone beneath it", async ({ page }) => {
  await page.goto("/home");
  const tones = await page.locator("main section[data-tone]").evaluateAll((els) => els.map((e) => e.getAttribute("data-tone")));
  expect(tones).toContain("light");
  expect(tones).toContain("dark");
  await expect(page.getByTestId("site-nav")).toHaveAttribute("data-tone", "dark");
  await page.locator("#problem").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.getElementById("problem")!.getBoundingClientRect().top + scrollY));
  await expect(page.getByTestId("site-nav")).toHaveAttribute("data-tone", "light");
});

guarded("the site opens dark, the mode switch moves to light, and the choice is remembered", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/about");
  const html = page.locator("html");
  // Black and red by default, whatever the system prefers.
  await expect(html).toHaveAttribute("data-site-theme", "dark");
  const toggle = page.getByTestId("theme-toggle").first();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(html).toHaveAttribute("data-site-theme", "light");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // Set before the first paint on the next page, sign-in screens included.
  await page.goto("/login");
  await expect(html).toHaveAttribute("data-site-theme", "light");
  await page.goto("/features");
  await expect(html).toHaveAttribute("data-site-theme", "light");
  await page.getByTestId("theme-toggle").first().click();
  await expect(html).toHaveAttribute("data-site-theme", "dark");
});

guarded("a new visitor waits for loading, chooses sound, and the gate shows once per session", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto("/home");
  const gate = page.getByTestId("enter-gate");
  await expect(gate).toBeVisible();
  await expect(gate.getByRole("status")).toContainText("Loading");
  // The page behind can't be reached until the visitor comes in.
  expect(await page.locator("#site-main").evaluate((m) => (m as HTMLElement).inert)).toBe(true);
  await gate.getByTestId("enter-sound").click({ timeout: 30_000 });
  await expect(gate).toHaveCount(0);
  await expect(page.getByTestId("sound-control").first().getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/about");
  await expect(page.getByTestId("enter-gate")).toBeHidden();
  await context.close();

  const fresh = await browser.newContext({ baseURL });
  const quiet = await fresh.newPage();
  await quiet.goto("/about");
  await quiet.getByTestId("enter-silent").click({ timeout: 30_000 });
  await expect(quiet.getByTestId("enter-gate")).toHaveCount(0);
  await expect(quiet.getByTestId("sound-control").first().getByRole("button")).toHaveAttribute("aria-pressed", "false");
  await fresh.close();
});

guarded("every section on every page has its own link, and the address bar follows the scroll", async ({ page }) => {
  for (const path of PAGES) {
    await page.goto(path);
    const missing = await page.locator("#site-main section:not([id])").count();
    expect(missing, `${path} has sections without an id`).toBe(0);
  }
  // A link to a section lands on it, under the nav.
  await page.goto("/platform/private");
  await expect.poll(async () => page.locator("#private").evaluate((s) => Math.round(s.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(160);
  await expect(page).toHaveURL(/\/platform\/private$/);
  // An older link with a hash lands the same way, and the address becomes the section's path.
  await page.goto("/about#never");
  await expect.poll(async () => page.locator("#never").evaluate((s) => Math.round(s.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(160);
  await page.goto("/about");
  await page.evaluate(() => window.scrollTo(0, 0));
  // Scrolling names the section being read, and the very top shows the page alone.
  await page.locator("#never").evaluate((s) => window.scrollTo(0, s.getBoundingClientRect().top + scrollY - 72));
  await expect(page).toHaveURL(/\/about\/never$/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page).toHaveURL(/\/about$/);
});

guarded("a section link opened by a new visitor lands on the section after the gate", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto("/home/mt5");
  await page.getByTestId("enter-silent").click({ timeout: 30_000 });
  await expect.poll(async () => page.locator("#mt5").evaluate((s) => Math.round(s.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(160);
  await expect(page).toHaveURL(/\/home\/mt5$/);
  await context.close();
});

guarded("every section path opens its page, and a section that doesn't exist is not found", async ({ page, guard }) => {
  guard.allow(/status of 404/);
  const { SITE_SECTIONS } = await import("../src/lib/site-paths");
  for (const [p, sections] of Object.entries(SITE_SECTIONS)) {
    await page.goto(`/${p}`);
    expect(await page.locator("#site-main section[id]").evaluateAll((all) => all.map((s) => s.id)), `/${p} sections`).toEqual(sections);
    for (const s of sections) expect((await page.request.get(`/${p}/${s}`)).status(), `/${p}/${s}`).toBe(200);
  }
  expect((await page.request.get("/home/no-such-section")).status()).toBe(404);
});
