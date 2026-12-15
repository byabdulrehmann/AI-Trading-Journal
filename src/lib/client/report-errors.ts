/**
 * Sends errors in this page to the server, for the administrators' Errors section: uncaught errors (React render
 * errors arrive here too, through reportError) and unhandled promise rejections. Only for signed-in users. Each
 * distinct error is sent once per page load, at most ten in all, and never anything from browser extensions or other
 * sites' scripts, which carry no useful detail.
 */
const MAX_PER_PAGE = 10;
// Harmless browser noise that isn't a bug in the app.
const NOISE = /^(ResizeObserver loop|Script error\.?$)|AbortError|The user aborted a request/i;

export function reportBrowserErrors(): () => void {
  const sent = new Set<string>();
  const send = (name: string, message: string) => {
    const key = `${name}: ${message}`;
    if (!message || NOISE.test(message) || NOISE.test(name) || sent.has(key) || sent.size >= MAX_PER_PAGE) return;
    sent.add(key);
    // keepalive: still sent if the error happened as the page was being left.
    void fetch("/api/errors", {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.slice(0, 100), message: message.slice(0, 2000), path: location.pathname }),
    }).catch(() => {});
  };
  const describe = (e: unknown): [string, string] =>
    e instanceof Error ? [e.name, e.message] : [typeof e === "object" && e && "name" in e ? String(e.name) : "Error", String(typeof e === "object" && e && "message" in e ? e.message : e)];

  const onError = (ev: ErrorEvent) => {
    // A script from an extension or another origin: no usable detail, and not the app's to fix.
    if (ev.filename && !ev.filename.startsWith(location.origin)) return;
    const [name, message] = ev.error === undefined || ev.error === null ? ["Error", ev.message] : describe(ev.error);
    send(name, message);
  };
  const onRejection = (ev: PromiseRejectionEvent) => send(...describe(ev.reason));
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
