import type { Page } from "@playwright/test";
import { dialog, expect, importCsv, loadJournal, open, row, test } from "./helpers";

// The e2e server runs on made-up prices (APP_FAKE_MARKET_DATA), named as such wherever they show.
const FAKE = "Test prices (not real market data)";
const usdSigned = (n: number) => `${n < 0 ? "−" : n > 0 ? "+" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A closed EURUSD long, scaled out in two exits. */
async function scaledTrade(page: Page) {
  const { accounts } = await (await page.request.get("/api/accounts")).json();
  const accountId = accounts.find((a: { source: string }) => a.source !== "backtest").id;
  const res = await page.request.post("/api/trades", {
    data: {
      accountId, symbol: "EURUSD", side: "long", openedAt: "2026-10-14T09:00:00.000Z", closedAt: "2026-10-14T11:00:00.000Z",
      entryPrice: 1.1, exitPrice: 1.104, quantity: 1, multiplier: 100000, stopPrice: 1.098,
      executions: [
        { role: "entry", price: 1.1, quantity: 1, executedAt: "2026-10-14T09:00:00.000Z" },
        { role: "exit", price: 1.102, quantity: 0.5, executedAt: "2026-10-14T10:00:00.000Z" },
        { role: "exit", price: 1.104, quantity: 0.5, executedAt: "2026-10-14T11:00:00.000Z" },
      ],
    },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).trade as { id: number; side: "long"; grossPnl: number; executions: unknown[] };
}

test("a trade with no prices says why there's no chart, and invents nothing", async ({ page }) => {
  await importCsv(page, ["US100,buy,2026-10-14 09:00,2026-10-14 10:00,20500,20550,1,20400,,0"]);
  await open(page, "/journal");
  await row(page, "US100").getByRole("button", { name: "US100" }).click();
  const chart = dialog(page).getByTestId("trade-chart");
  await expect(chart.getByTestId("no-prices")).toContainText("only currency pairs, gold and silver have prices");
  await expect(chart.getByTestId("candle-chart")).toHaveCount(0);
  await expect(chart.getByRole("link", { name: "Replay this trade" })).toHaveCount(0);
  const t = (await (await page.request.get("/api/trades")).json()).trades[0];
  const res = await (await page.request.get(`/api/trades/${t.id}/bars`)).json();
  expect([res.source, res.bars.length]).toEqual([null, 0]);
  expect(t.mae).toBeNull();
});

test("a priced trade shows a chart that names its source, and MAE and MFE", async ({ page }) => {
  const t = await scaledTrade(page);
  await open(page, "/journal");
  await page.locator(`#trade-row-${t.id}`).getByRole("button", { name: "EURUSD" }).click();
  const chart = dialog(page).getByTestId("trade-chart");
  await expect(chart.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
  await expect(chart.getByText(new RegExp(`bars from ${FAKE.replace(/[()]/g, "\\$&")}`))).toBeVisible();
  await expect(chart.getByTestId("excursions")).toContainText("Best");
  const saved = (await (await page.request.get(`/api/trades/${t.id}`)).json()).trade;
  expect(saved.mae).not.toBeNull();
  expect(saved.mfe).not.toBeNull();
  expect(saved.mae).toBeGreaterThanOrEqual(0);
});

test("replaying a scaled trade: it steps, plays, and ends on the trade's own gross result", async ({ page }) => {
  const t = await scaledTrade(page);
  await open(page, `/replay?trade=${t.id}`);
  await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();

  const bar = page.getByTestId("replay-bar");
  const realized = page.getByTestId("replay-realized");
  const size = page.getByTestId("replay-size");
  const number = async () => Number((await bar.textContent())!.split(" of ")[0]);
  await expect(size).toHaveText("Flat");
  await expect(realized).toHaveText("$0.00");

  const start = await number();
  await page.getByRole("button", { name: "Forward one bar" }).click();
  expect(await number()).toBe(start + 1);
  await page.getByRole("button", { name: "Back one bar" }).click();
  expect(await number()).toBe(start);

  // The first fill opens the position.
  await page.getByRole("button", { name: "Next fill" }).click();
  await expect(size).toHaveText(/^Long /);
  await expect(page.getByTestId("replay-fills").locator("li")).toHaveCount(1);

  // Playing moves on, faster at a higher speed, and pausing holds.
  const before = await number();
  await page.getByRole("radiogroup", { name: "Replay speed" }).getByRole("radio", { name: "10x" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(number).toBeGreaterThan(before + 2);
  await page.getByRole("button", { name: "Pause" }).click();
  const held = await number();
  await page.waitForTimeout(400);
  expect(await number()).toBe(held);

  await page.getByRole("button", { name: "Jump to the end" }).click();
  await expect(size).toHaveText("Flat");
  await expect(page.getByTestId("replay-fills").locator("li")).toHaveCount(t.executions.length);
  await expect(realized).toHaveText(usdSigned(t.grossPnl));
  await expect(page.getByRole("button", { name: "Play" })).toBeDisabled();

  await page.getByRole("button", { name: "Back to the start" }).click();
  await expect(size).toHaveText("Flat");
  await expect(realized).toHaveText("$0.00");
});

test("keyboard: space plays and pauses, arrows step", async ({ page }) => {
  const t = await scaledTrade(page);
  await open(page, `/replay?trade=${t.id}`);
  const bar = page.getByTestId("replay-bar");
  await expect(bar).toBeVisible();
  const number = async () => Number((await bar.textContent())!.split(" of ")[0]);
  const start = await number();
  await page.keyboard.press("ArrowRight");
  await expect.poll(number).toBe(start + 1);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(number).toBe(start);
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
});

test("replaying a day: every trade in the instrument, ending on their combined gross", async ({ page }) => {
  const t = await scaledTrade(page);
  const body = await (await page.request.get("/api/replay/day?date=2026-10-14")).json();
  expect(body.bars.length).toBeGreaterThan(0);
  await open(page, `/replay?day=2026-10-14&symbol=EURUSD`);
  await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "Jump to the end" }).click();
  await expect(page.getByTestId("replay-realized")).toHaveText(usdSigned(t.grossPnl));
  await expect(page.getByTestId("linked-notes")).toBeVisible();
});

test("reaching replay: the chooser, a day with nothing, and the daily journal's link", async ({ page }) => {
  await loadJournal(page);
  await open(page, "/replay");
  await expect(page.getByTestId("replay-trades").locator("li").first()).toBeVisible();
  await page.getByTestId("replay-trades").getByRole("link").first().click();
  await expect(page).toHaveURL(/trade=\d+/);
  // A chart where the instrument has prices, the reason where it hasn't: never invented bars.
  await expect(page.getByTestId("candle-chart").or(page.getByTestId("no-prices")).first()).toBeVisible();

  await open(page, "/replay?day=2020-01-01");
  await expect(page.getByTestId("no-prices")).toContainText("No trades opened on this day");

  await open(page, "/day?date=2026-10-14");
  await page.getByRole("link", { name: "Replay this day" }).click();
  await expect(page).toHaveURL(/\/replay\?day=2026-10-14/);
});

test("reports: reading prices fills MAE and MFE, and the figures match by recount", async ({ page }) => {
  await scaledTrade(page);
  await scaledTrade(page);
  const before = await (await page.request.get("/api/analytics?symbol=EURUSD")).json();
  expect(before.report.unread).toBe(2);
  await open(page, "/analytics?tab=risk&symbol=EURUSD");
  await page.getByRole("button", { name: "Read prices for them" }).click();
  await expect(page.getByText(/^Read \d+\.$/)).toBeVisible({ timeout: 60_000 });
  const a = await (await page.request.get("/api/analytics?symbol=EURUSD")).json();
  expect(a.report.unread).toBe(0);
  expect(a.report.excursions.sample).toBe(a.metrics.closedTrades);
  await expect(page.getByTestId("excursion-report")).toContainText(`${a.report.excursions.sample} trades with prices and a stop`);
});
