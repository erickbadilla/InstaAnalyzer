/**
 * Quick diagnostic (2026-11-25): how the profile page renders its stat row
 * NOW (the 2026-11-18 census predates a layout restructure — the feed lost
 * its <header>). Read-only. Waits for hydration, then dumps every element
 * whose full text looks like a stat count, plus the profile-header region.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";
const USERNAME = "erickbadilla_";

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
  if ((document.body?.innerText || "").length < 300) return null;
  const STAT = /^\s*\d[\d.,]*[km]?\s*(followers?|following)\s*$/i;
  const stats = [];
  const seen = new Set();
  for (const el of document.querySelectorAll("*")) {
    const t = (el.textContent || "").trim();
    if (t.length === 0 || t.length > 40 || !STAT.test(t)) continue;
    const r = el.getBoundingClientRect();
    const key = `${t}|${Math.round(r.x)}|${Math.round(r.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stats.push({
      tag: el.tagName,
      cls: (el.className || "").toString().slice(0, 80),
      text: t,
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
      aria: el.getAttribute("aria-label") || null,
      role: el.getAttribute("role") || null,
    });
  }
  // Anything else mentioning "followers" (broader net, short strings only).
  const mentions = [];
  for (const el of document.querySelectorAll("a, button, span, div, h1, h2, h3")) {
    const t = (el.textContent || "").trim();
    if (t.length === 0 || t.length > 60 || !/followers?/i.test(t)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    mentions.push({
      tag: el.tagName,
      text: t.slice(0, 60),
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
      aria: el.getAttribute("aria-label") || null,
    });
  }
  return {
    url: location.href,
    title: document.title,
    bodyTextLen: (document.body.innerText || "").length,
    stats: stats.slice(0, 20),
    mentions: mentions.slice(0, 30),
  };
};

try {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());
  await page.goto(`https://www.instagram.com/${USERNAME}/`, {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  const dump = await until(page, DUMP, { deadlineMs: 45_000 });
  await page.screenshot({ path: "profile-diag.png" }).catch(() => {});
  console.log(JSON.stringify(dump ?? { error: "NOT_RENDERED after 45s", url: page.url() }, null, 1));
  await context.close();
} catch (err) {
  console.log(JSON.stringify({ error: String(err?.message ?? err) }));
}
