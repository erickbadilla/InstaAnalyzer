import "./setup";
import { test, expect } from "bun:test";

import { en } from "../src/i18n/en";
import { es } from "../src/i18n/es";
import { makeT } from "../src/i18n";

test("es catalog has exactly the keys of en (no missing/extra translations)", () => {
  expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
});

test("t() substitutes {vars}", () => {
  const t = makeT("en");
  expect(t("common.selected", { count: 5 })).toBe("5 selected");
  expect(t("common.pageOf", { page: 2, pages: 9 })).toBe("Page 2 of 9");
});

test("t() renders Spanish values", () => {
  const t = makeT("es");
  expect(t("rel.selected", { count: 3 })).toContain("3");
});
