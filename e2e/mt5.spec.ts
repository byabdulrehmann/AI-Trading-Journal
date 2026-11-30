import { expect, open, test } from "./helpers";

/** What JournalSync.mq5 sends: one account with one closed trade, one open position and its balance. */
function report(login: number) {
  const T = 1_780_000_000;
  const deal = (ticket: number, type: number, entry: number, price: number, profit: number) =>
    ({ ticket, order: ticket + 1000, time: T + ticket, time_msc: (T + ticket) * 1000, type, entry, position_id: 70, volume: 1, price, commission: -2, swap: 0, profit, fee: 0, symbol: "EURUSD", sl: 0, tp: 0 });
  return {
    server: "Broker-Demo",
    payload: {
      account: { login, currency: "USD", company: "Test Broker", balance: 10250, equity: 10300, margin: 100, margin_free: 10200, margin_level: 10300, profit: 50, leverage: 100, margin_mode: 2, trade_allowed: true },
      positions: [{ identifier: 71, symbol: "EURUSD", type: 0, volume: 0.5, price_open: 1.1, price_current: 1.101, sl: 0, tp: 0, swap: 0, profit: 50, time: T, time_msc: T * 1000 }],
      orders: [],
      deals: [deal(1, 0, 0, 1.1, 0), deal(2, 1, 1, 1.105, 500)],
      history_orders: [],
      symbols: { EURUSD: { name: "EURUSD", trade_contract_size: 100000, digits: 5, point: 0.00001, trade_tick_size: 0.00001, trade_tick_value: 1, currency_base: "EUR", currency_profit: "USD" } },
      quote_time: T,
      utc_now: T,
    },
  };
}

test("connecting MT5: make a token, the connector reports with it, the account appears, and revoking stops it", async ({ page, playwright, baseURL, guard }) => {
  guard.allow(/status of 401/);
  await open(page, "/accounts");
  const setup = page.getByTestId("connector-setup");
  await expect(setup.getByRole("link", { name: "Download the connector" })).toHaveAttribute("href", "/connectors/JournalSync.mq5");
  await expect(setup.getByRole("link", { name: "the MT4 connector" })).toHaveAttribute("href", "/connectors/JournalSync.mq4");
  await setup.getByLabel("Name (optional)").fill("Test terminal");
  await setup.getByRole("button", { name: "Make a connector token" }).click();
  const token = (await setup.getByTestId("fresh-token").innerText()).trim();
  expect(token).toMatch(/^mt5c_/);

  // The connector: no cookie, only the token.
  const connector = await playwright.request.newContext({ baseURL });
  const sent = await connector.post("/api/ingest/mt5", { data: report(880011), headers: { authorization: `Bearer ${token}` } });
  expect(sent.status()).toBe(200);
  expect(await sent.json()).toMatchObject({ ok: true, tradesCreated: 1 });

  await page.reload();
  const card = page.getByRole("heading", { name: "Test Broker 880011" }).locator("xpath=ancestor::section[1]");
  await expect(card).toContainText("880011 on Broker-Demo");
  await expect(card).toContainText("$10,250.00");
  await expect(card.getByRole("table")).toContainText("EURUSD");
  await expect(setup).toContainText(/last report/);
  const { accounts } = await (await page.request.get("/api/accounts")).json();
  const account = accounts.find((a: { name: string }) => a.name === "Test Broker 880011");
  const { trades } = await (await page.request.get(`/api/trades?accountId=${account.id}`)).json();
  expect(trades.map((t: { symbol: string; status: string; source: string }) => [t.symbol, t.status, t.source])).toEqual([["EURUSD", "closed", "mt5"]]);

  page.on("dialog", (d) => void d.accept());
  await setup.getByRole("button", { name: "Revoke Test terminal" }).click();
  await expect(setup.getByRole("button", { name: "Revoke Test terminal" })).toHaveCount(0);
  expect((await connector.post("/api/ingest/mt5", { data: report(880011), headers: { authorization: `Bearer ${token}` } })).status()).toBe(401);
  await connector.dispose();
});

test("both connector downloads are the read-only Expert Advisors", async ({ page }) => {
  for (const file of ["JournalSync.mq5", "JournalSync.mq4"]) {
    const res = await page.request.get(`/connectors/${file}`);
    expect(res.status()).toBe(200);
    const text = await res.text();
    expect(text).toContain("JournalSync");
    expect(text).not.toMatch(/\b(OrderSend|OrderClose|OrderCloseBy|OrderModify|OrderDelete|PositionClose)\s*\(|CTrade/);
  }
});
