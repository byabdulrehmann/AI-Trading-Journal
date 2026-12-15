import { test } from "node:test";
import assert from "node:assert/strict";
import { DOWNLOAD_TRIES, retryDownload } from "./browser-model";

const noPause = async () => {};
const dropped = new TypeError("Failed to execute 'add' on 'Cache': Cache.add() encountered a network error");

test("a dropped download is tried again until it loads", async () => {
  let calls = 0;
  const retries: number[] = [];
  const result = await retryDownload(async () => (++calls < 3 ? Promise.reject(dropped) : "engine"), (n) => retries.push(n), noPause);
  assert.equal(result, "engine");
  assert.deepEqual(retries, [1, 2]);
});

test("after the last try the trader gets a plain message", async () => {
  let calls = 0;
  await assert.rejects(
    retryDownload(async () => { calls++; throw dropped; }, () => {}, noPause),
    /download was interrupted\. Send your message again/,
  );
  assert.equal(calls, DOWNLOAD_TRIES);
});

test("other errors are not retried", async () => {
  let calls = 0;
  await assert.rejects(retryDownload(async () => { calls++; throw new Error("shader-f16 unsupported"); }, () => {}, noPause), /shader-f16/);
  assert.equal(calls, 1);
});
