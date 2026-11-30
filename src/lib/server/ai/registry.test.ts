import assert from "node:assert/strict";
import { test } from "node:test";
import { Settings } from "@/lib/domain/types";
import { resolveActive } from "./registry";

test("an in-browser model dropped for its licence gives way to the default; an offered one is kept", () => {
  const pick = (model: string) => resolveActive(Settings.parse({ jarvis: { provider: "browser", model } })).model;
  assert.equal(pick("Qwen2.5-3B-Instruct-q4f16_1-MLC"), "Qwen2.5-1.5B-Instruct-q4f16_1-MLC");
  assert.equal(pick("Phi-3.5-mini-instruct-q4f16_1-MLC"), "Phi-3.5-mini-instruct-q4f16_1-MLC");
});
