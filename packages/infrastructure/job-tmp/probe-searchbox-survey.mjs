/**
 * Purely observational survey of the Instagram home/feed page (2026-11-20).
 * NO typing, NO clicking — only DOM reads and a screenshot. The goal is to
 * find the GLOBAL search affordance, which is NOT a plain
 * `input[type=search]` / `placeholder="Search"` (the first probe found zero).
 *
 * Same security contract as the other probes: the user's own visible
 * persistent profile; a challenge/login page stops the probe.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

const SURVEY = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const inputs = [...document.querySelectorAll("input")].map((i) => ({
    tag: "input", type: i.type, placeholder: i.placeholder || null,
    ariaLabel: i.getAttribute("aria-label"), role: i.getAttribute("role"),
    inHeader: !!i.closest("header"), rect: box(i), visible: isVisible(i),
  }));
  const editables = [...document.querySelectorAll("[contenteditable=''], [contenteditable='true']")].map((e) => ({
    tag: e.tagName, contenteditable: e.getAttribute("contenteditable"),
    ariaLabel: e.getAttribute("aria-label"), role: e.getAttribute("role"),
    text: (e.textContent || "").slice(0, 40), inHeader: !!e.closest("header"), rect: box(e), visible: isVisible(e),
  }));
  // Any element (any tag) whose aria-label or placeholder mentions search.
  const searchLabeled = [...document.querySelectorAll("[aria-label], [placeholder]")]
    .filter((e) => {
      const label = (e.getAttribute("aria-label") || "") + " " + (e.getAttribute("placeholder") || "");
      return /search/i.test(label);
    })
    .map((e) => ({
      tag: e.tagName, type: e.getAttribute("type"), placeholder: e.getAttribute("placeholder"),
      ariaLabel: e.getAttribute("aria-label"), role: e.getAttribute("role"),
      inHeader: !!e.closest("header"), rect: box(e), visible: isVisible(e),
    }));
  // The left sidebar / nav structure (the search usually lives here on desktop).
  const navs = [...document.querySelectorAll("nav, [role='navigation'], aside")].map((n) => ({
    tag: n.tagName, role: n.getAttribute("role"), inHeader: !!n.closest("header"),
    rect: box(n), visible: isVisible(n),
    inputCount: n.querySelectorAll("input").length,
    editableCount: n.querySelectorAll("[contenteditable]").length,
    firstText: (n.textContent || "").trim().slice(0, 60),
  }));
  return { title: document.title, url: location.href, inputs, editables, searchLabeled, navs };
};

async function main() {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());
  try {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const url = page.url();
    if (/challenges|checkpoint|two[_-]?factor|suspended/i.test(url) || /(accounts\/)?login(\.|\/|\?|$)/i.test(url)) {
      say("STOP", { url, reason: /challenges|checkpoint|two[_-]?factor|suspended/i.test(url) ? "challenge" : "not_logged_in" });
      await sleep(2000);
      return;
    }
    // Bounded hydration wait: sample a few times (the feed shell races).
    let data = null;
    for (let i = 0; i < 8; i++) {
      data = await page.evaluate(SURVEY).catch(() => null);
      if (data && (data.inputs.length || data.editables.length || data.searchLabeled.length)) break;
      await sleep(700);
    }
    say("SURVEY", data);
    await page.screenshot({ path: "job-tmp/home-page.png", fullPage: false }).catch(() => {});
    // Also a left-clip screenshot (the search box is usually top-left).
    await page.screenshot({ path: "job-tmp/home-top-left.png", clip: { x: 0, y: 0, width: 500, height: 400 } }).catch(() => {});
    console.log("done (read-only; screenshot to job-tmp/home-page.png)");
  } catch (error) {
    say("ERROR", String(error));
  } finally {
    await context.close().catch(() => {});
  }
}

await main();
