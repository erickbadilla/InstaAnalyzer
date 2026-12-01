/**
 * Quick diagnostic (2026-11-25, v3): the hydrated feed's real structure.
 * Read-only. Waits for feed content (body text length), then dumps every
 * anchor in the left sidebar and top region, plus header/main presence.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(page, fn, { deadlineMs = 45_000, pollMs = 500 } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

const DUMP = () => {
  // Hydrated when the feed has real content (the shell has ~0 body text).
  if ((document.body?.innerText || "").length < 300) return null;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const describe = (a) => {
    const r = a.getBoundingClientRect();
    return {
      href: (a.getAttribute("href") || "").slice(0, 60),
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
      text: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24),
      hasImg: !!a.querySelector("img"),
      aria: a.getAttribute("aria-label") || null,
    };
  };
  const all = [...document.querySelectorAll("a[href]")].filter(isVisible);
  return {
    url: location.href,
    title: document.title,
    headerExists: !!document.querySelector("header"),
    mainExists: !!document.querySelector("main"),
    navExists: !!document.querySelector("nav"),
    sidebarAnchors: all.filter((a) => a.getBoundingClientRect().x < 100).map(describe).slice(0, 20),
    topAnchors: all.filter((a) => {
      const r = a.getBoundingClientRect();
      return r.y >= 0 && r.y < 130;
    }).map(describe).slice(0, 20),
  };
};

try {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());
  await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  if (/^https?:\/\/(www\.)?instagram\.com\/(accounts\/)?login/.test(page.url())) {
    console.log(JSON.stringify({ error: "NOT_LOGGED_IN" }));
    await context.close();
    process.exit(0);
  }
  const dump = await until(page, DUMP, { deadlineMs: 45_000 });
  await page.screenshot({ path: "header-diag.png" }).catch(() => {});
  console.log(JSON.stringify(dump ?? { error: "NOT_RENDERED after 45s" }, null, 1));
  await context.close();
} catch (err) {
  console.log(JSON.stringify({ error: String(err?.message ?? err) }));
}
