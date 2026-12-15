import assert from "node:assert/strict";
import { test } from "node:test";

/** The browser side of error tracking, with a stand-in window: which errors are sent, and how often. */
const win = new EventTarget();
const g = globalThis as unknown as Record<string, unknown>;
g.window = win;
g.location = { origin: "https://app.example.test", pathname: "/trades/41" };
const posted: { name: string; message: string; path: string }[] = [];
g.fetch = async (_url: string, init: RequestInit) => {
  posted.push(JSON.parse(init.body as string));
  return new Response(null, { status: 204 });
};

const { reportBrowserErrors } = await import("./report-errors");

const error = (props: Record<string, unknown>) => Object.assign(new Event("error"), props);
const rejection = (reason: unknown) => Object.assign(new Event("unhandledrejection"), { reason });

test("sends the app's own errors once each, and nothing from extensions or noise", () => {
  const stop = reportBrowserErrors();
  win.dispatchEvent(error({ error: new TypeError("x is undefined"), message: "x is undefined", filename: "https://app.example.test/_next/static/chunks/page.js" }));
  win.dispatchEvent(error({ error: new TypeError("x is undefined"), message: "x is undefined", filename: "https://app.example.test/_next/static/chunks/page.js" }));
  win.dispatchEvent(error({ error: new Error("from an extension"), message: "from an extension", filename: "chrome-extension://abc/content.js" }));
  win.dispatchEvent(error({ error: null, message: "Script error.", filename: "" }));
  win.dispatchEvent(error({ error: null, message: "ResizeObserver loop completed with undelivered notifications.", filename: "" }));
  win.dispatchEvent(rejection(new RangeError("bad range")));
  win.dispatchEvent(rejection("plain string reason"));
  win.dispatchEvent(rejection(new DOMException("The user aborted a request.", "AbortError")));
  assert.deepEqual(posted, [
    { name: "TypeError", message: "x is undefined", path: "/trades/41" },
    { name: "RangeError", message: "bad range", path: "/trades/41" },
    { name: "Error", message: "plain string reason", path: "/trades/41" },
  ]);

  for (let i = 0; i < 20; i++) win.dispatchEvent(rejection(new Error(`distinct ${i}`)));
  assert.equal(posted.length, 10, "at most ten reports per page load");

  stop();
  posted.length = 0;
  win.dispatchEvent(rejection(new Error("after stop")));
  assert.equal(posted.length, 0, "signing out stops reporting");
});
