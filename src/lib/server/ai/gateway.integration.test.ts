import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";

/** Fault drills for the model gateway, against fake providers and a throwaway database. */
process.env.APP_PGLITE_DIR = "memory://";
process.env.AI_FIRST_TOKEN_MS = "200";

const { all, closeDb, run } = await import("../db");
const { breakerOpen, gatewayStream, openCircuits } = await import("./gateway");
const { ProviderError } = await import("./types");
type Provider = import("./types").JarvisProvider;
type Report = import("./gateway").GatewayReport;

/** A provider whose calls follow a script: a reply, an error, or a stall. */
function fake(id: string, script: (string | InstanceType<typeof ProviderError> | "stall")[]): Provider & { calls: number } {
  const p = {
    id,
    label: id,
    defaultModel: "m",
    calls: 0,
    status: () => ({ configured: true, external: true }),
    listModels: async () => [],
    async *stream(req: { signal: AbortSignal; onUsage?: (u: { input_tokens: number; output_tokens: number }) => void }) {
      const step = script[Math.min(p.calls++, script.length - 1)];
      if (step instanceof ProviderError) throw step;
      if (step === "stall") {
        await new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        return;
      }
      req.onUsage?.({ input_tokens: 100, output_tokens: 20 });
      for (const word of step.split(" ")) yield `${word} `;
    },
  };
  return p as unknown as Provider & { calls: number };
}

const report = (): Report => ({ provider: null, model: null, retries: 0, fallback: null, firstTokenMs: null, usage: null });
const ctx = { system: "s", messages: [{ role: "user" as const, content: "q" }], context: {} as never };
async function collect(chain: { provider: Provider; model: string }[], r = report(), signal = new AbortController().signal) {
  let text = "";
  for await (const c of gatewayStream(chain, ctx, signal, r)) text += c;
  return { text: text.trim(), r };
}
const down = () => new ProviderError("down", "unavailable", true);

beforeEach(() => run("DELETE FROM ai_breaker"));
after(() => closeDb());

describe("model gateway", () => {
  test("a passing error is retried, and the answer and its token counts come through", async () => {
    const a = fake("a", [down(), "hello there"]);
    const { text, r } = await collect([{ provider: a, model: "m1" }]);
    assert.equal(text, "hello there");
    assert.deepEqual([a.calls, r.retries, r.fallback, r.usage], [2, 1, null, { input: 100, output: 20, cacheRead: 0 }]);
  });

  test("after its retries a failing model falls back to the next in the chain", async () => {
    const a = fake("a", [down()]);
    const b = fake("b", ["from b"]);
    const { text, r } = await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]);
    assert.equal(text, "from b");
    assert.deepEqual([a.calls, r.provider, r.fallback], [3, "b", "b/m2"]);
  });

  test("a wrong key isn't retried, but still falls back", async () => {
    const a = fake("a", [new ProviderError("bad key", "auth")]);
    const b = fake("b", ["ok"]);
    assert.equal((await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }])).text, "ok");
    assert.equal(a.calls, 1);
  });

  test("a refusal is never passed on to another model", async () => {
    const a = fake("a", [new ProviderError("no", "refused")]);
    const b = fake("b", ["would answer"]);
    await assert.rejects(collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]), /no/);
    assert.equal(b.calls, 0);
  });

  test("five failures in a minute open the circuit; the model is skipped until it cools down", async () => {
    const a = fake("a", [new ProviderError("429", "rate_limited", true)]);
    const b = fake("b", ["ok"]);
    await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]); // 3 failures
    await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]); // 2 more open it, then it's skipped
    assert.equal(a.calls, 5);
    assert.ok(await breakerOpen("a/m1"));
    assert.deepEqual(await openCircuits(), ["a/m1"]);
    await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]);
    assert.equal(a.calls, 5, "skipped while open");
    assert.equal(await breakerOpen("a/m1", Date.now() + 31_000), false, "half-open after 30 s");
  });

  test("a success closes the circuit's count", async () => {
    const a = fake("a", [down(), down(), "fine"]);
    await collect([{ provider: a, model: "m1" }]);
    assert.deepEqual(await all("SELECT failures FROM ai_breaker WHERE target = 'a/m1'"), [{ failures: "[]" }]);
  });

  test("a model that never starts answering times out and falls back", async () => {
    const a = fake("a", ["stall"]);
    const b = fake("b", ["late but here"]);
    const { text, r } = await collect([{ provider: a, model: "m1" }, { provider: b, model: "m2" }]);
    assert.equal(text, "late but here");
    assert.equal(a.calls, 3);
    assert.ok(r.firstTokenMs! >= 3 * 200);
  });

  test("with every model down, the last error is thrown", async () => {
    await assert.rejects(collect([{ provider: fake("a", [down()]), model: "m1" }]), /down/);
  });
});
