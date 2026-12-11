import assert from "node:assert/strict";
import { test } from "node:test";
import { pagePath, sectionHref } from "./site-paths";

test("a section address names only that page's own sections", () => {
  assert.equal(sectionHref("/home", "mt5"), "/home/mt5");
  // The home page's last section seen while on /platform once grew /platform/reveal/reveal/… on every scroll.
  assert.equal(sectionHref("/platform", "reveal"), "/platform");
  assert.equal(sectionHref(pagePath(sectionHref("/platform", "reveal")), "reveal"), "/platform");
  assert.equal(sectionHref("/login", "reveal"), "/login");
});
