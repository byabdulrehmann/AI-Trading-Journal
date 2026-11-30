import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ftsQuery, fuse, kindsFor, RECORD_KINDS } from "./rag";
import { toSpeech } from "@/components/jarvis/useVoice";

describe("retrieval helpers", () => {
  test("a question becomes its words joined by OR, without filler words or query syntax", () => {
    assert.equal(ftsQuery("Why did I lose on EURUSD?"), "lose | eurusd");
    assert.equal(ftsQuery('NEAR "x" OR * -y & !z'), "near");
    assert.equal(ftsQuery("what is the ?"), null);
  });

  test("fusion rewards a record that ranks well in both lists", () => {
    const out = fuse([
      [1, 2, 3],
      [3, 4, 1],
    ]);
    assert.deepEqual(
      out.map((x) => x.id),
      [1, 3, 2, 4],
    );
  });

  test("the sharing level decides which kinds of record can be retrieved", () => {
    assert.deepEqual(kindsFor("metrics"), []);
    assert.deepEqual(kindsFor("trades"), ["trade"]);
    assert.deepEqual(kindsFor("trades_with_notes"), [...RECORD_KINDS]);
  });
});

describe("spoken replies", () => {
  test("markdown is dropped and trade citations are read as words", () => {
    assert.equal(toSpeech("**Recorded:** see [#12] and _this_.\n\n- one\n- [link](/x)"), "Recorded: see trade 12 and this. one link");
    assert.equal(toSpeech("net −134.00 on EUR_USD"), "net −134.00 on EUR_USD");
  });
});
