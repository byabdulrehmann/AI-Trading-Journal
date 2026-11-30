import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dailySeconds, easternSeconds, parseBars, parseCalendar, toQuarterHours } from "./fmp";

const utc = (iso: string) => Date.parse(iso) / 1000;

describe("Financial Modeling Prep, read the way its docs describe", () => {
  test("forex times are US Eastern, daylight saving included", () => {
    assert.equal(easternSeconds("2026-07-30 13:15:00"), utc("2026-07-30T17:15:00Z")); // EDT, UTC-4
    assert.equal(easternSeconds("2026-01-15 13:15:00"), utc("2026-01-15T18:15:00Z")); // EST, UTC-5
    assert.equal(easternSeconds("yesterday"), null);
  });

  test("candles: good rows kept, anything missing or not a number skipped", () => {
    const rows = [
      { date: "2026-07-30 13:15:00", open: 1.1521, low: 1.15194, high: 1.1521, close: 1.15194, volume: 91 },
      { date: "2026-07-30 13:20:00", open: "1.1", low: 1, high: 1, close: 1 },
      { date: "2026-07-30 13:25:00", open: 1, high: 1, close: 1 },
      "junk",
    ];
    assert.deepEqual(parseBars(rows, easternSeconds), [{ t: utc("2026-07-30T17:15:00Z"), o: 1.1521, h: 1.1521, l: 1.15194, c: 1.15194 }]);
    assert.deepEqual(parseBars({ "Error Message": "Invalid API KEY" }, easternSeconds), []);
  });

  test("a daily bar opens at that day's midnight UTC", () => {
    assert.equal(dailySeconds("2026-07-30"), utc("2026-07-30T00:00:00Z"));
    assert.equal(dailySeconds("2026-07-30 00:00:00"), null);
  });

  test("calendar: major currencies, medium and high impact, values with their unit", () => {
    const rows = [
      { date: "2026-07-29 12:30:00", country: "US", event: "Nonfarm Payrolls", currency: "USD", previous: 147, estimate: 110, actual: null, impact: "High", unit: "K" },
      { date: "2026-07-29 09:00:00", country: "DE", event: "CPI YoY", currency: "EUR", previous: 2.1, estimate: 2, actual: 2.3, impact: "Medium", unit: "%" },
      { date: "2026-07-29 03:30:00", country: "SG", event: "Import Prices YoY (Jun)", currency: "SGD", previous: 18.5, estimate: 21, actual: 13.6, impact: "High", unit: "%" },
      { date: "2026-07-29 10:00:00", country: "GB", event: "Mortgage approvals", currency: "GBP", impact: "Low" },
      { date: "not a date", currency: "USD", event: "X", impact: "High" },
    ];
    assert.deepEqual(parseCalendar(rows), [
      { at: "2026-07-29T12:30:00.000Z", allDay: false, currency: "USD", title: "Nonfarm Payrolls", impact: "high", actual: "", forecast: "110K", previous: "147K" },
      { at: "2026-07-29T09:00:00.000Z", allDay: false, currency: "EUR", title: "CPI YoY", impact: "medium", actual: "2.3%", forecast: "2%", previous: "2.1%" },
    ]);
  });

  test("15-minute bars are built from 5-minute ones on the quarter hour", () => {
    const b = (t: number, o: number, h: number, l: number, c: number) => ({ t, o, h, l, c });
    assert.deepEqual(toQuarterHours([b(900, 1, 2, 0.9, 1.5), b(1200, 1.5, 3, 1.4, 2), b(1500, 2, 2.1, 0.5, 1), b(1800, 1, 1, 1, 1)]), [
      b(900, 1, 3, 0.5, 1),
      b(1800, 1, 1, 1, 1),
    ]);
  });
});
