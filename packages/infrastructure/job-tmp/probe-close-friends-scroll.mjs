#!/usr/bin/env node
/**
 * Read-only follow-up to the CF census (ADR 0015): does the Close Friends
 * page LAZY-LOAD more rows on window scroll, or is 200 a hard render cap?
 *
 * The 2026-11-22 census rendered 200 rows (199 of the account's 234
 * snapshot following; the live header now reads 237). The panel has no
 * inner scroller (12,263px of rows in the DOM), so the only load trigger
 * left is a WINDOW scroll. This probe scrolls the window to the bottom of
 * the page repeatedly (a read gesture — the same one a person makes when a
 * list looks short) and records whether the row count grows.
 *
 * Clicks: NONE. Scroll + read only.
 *
 * Usage: node probe-close-friends-scroll.mjs [userDataDir]
 */
import { writeFileSync } from "node:fs";

import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const URL_TARGET = "https://www.instagram.com/accounts/close_friends/";
const VIEWPORT = { width: 1280, height: 900 };
const OUT_DIR = "/tmp/close-friends-scroll";

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Reads every rendered CF row + the current scroll position. SELF-CONTAINED
 * (page.evaluate serializes the function body; nothing may close over this
 * module's scope — the gotcha that burned the earlier probes).
 */
const READ_ALL_ROWS = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const text = (el) => normalize(el.innerText || el.textContent);
  const out = {
    url: location.href,
    rows: [],
    spinner: null,
    scrollY: Math.round(window.scrollY),
    scrollHeight: document.body ? document.body.scrollHeight : null,
    panelHeight: null,
  };
  const candidates = [];
  for (const el of document.querySelectorAll("h1, h2, h3")) {
    if (!/close friend/i.test(text(el))) continue;
    let p = el;
    for (let i = 0; i < 12 && p; i++) {
      if (/don't send notifications/i.test(text(p))) {
        candidates.push({ panel: p });
        break;
      }
      p = p.parentElement;
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.panel.getBoundingClientRect().width - b.panel.getBoundingClientRect().width);
  const { panel } = candidates[0];
  out.panelHeight = Math.round(panel.getBoundingClientRect().height);

  const USERNAME = /^[a-z0-9._]{1,30}$/;
  const rowDivs = [...panel.querySelectorAll("div")].filter((el) => {
    const style = el.getAttribute("style") || "";
    if (!/cursor:\s*pointer/.test(style)) return false;
    if (!/space-between/.test(style)) return false;
    const rr = el.getBoundingClientRect();
    if (rr.width < 400 || rr.height < 30 || rr.height > 120) return false;
    if (!el.querySelector("img")) return false;
    return isVisible(el);
  });
  const seen = new Set();
  for (const row of rowDivs) {
    const rr = row.getBoundingClientRect();
    const key = Math.round(rr.top) + ":" + Math.round(rr.left);
    if (seen.has(key)) continue;
    seen.add(key);
    const spans = [...row.querySelectorAll("span")].filter((s) => isVisible(s));
    const boldSpan = spans.find((s) => Number(getComputedStyle(s).fontWeight) >= 600 && USERNAME.test(text(s).toLowerCase().replace(/^@/, "")));
    const kids = [...row.children].filter(isVisible);
    const circleContainer = kids.slice(-1)[0];
    const circleBtn = circleContainer ? circleContainer.querySelector("[role='button']") : null;
    const circleIcon = circleBtn ? circleBtn.querySelector("div") : null;
    const circleStyle = circleIcon ? (circleIcon.getAttribute("style") || "") : "";
    const mask = (circleStyle.match(/mask-image:\s*url\(["']?([^"')]+)/i) || [])[1] || null;
    out.rows.push({
      username: boldSpan ? text(boldSpan).slice(0, 40) : null,
      checked: mask ? /circle-check__filled/i.test(mask) : null,
    });
  }
  const searchInput = [...panel.querySelectorAll("input, textarea")].find((i) => isVisible(i) && /search/i.test(i.getAttribute("placeholder") || "")) || null;
  if (searchInput) {
    const boxTop = searchInput.getBoundingClientRect().bottom;
    for (const el of panel.querySelectorAll("div, img, svg")) {
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.width > 80 || r.height < 12 || r.height > 80) continue;
      if (r.top < boxTop + 20) continue;
      if (!isVisible(el)) continue;
      const s = getComputedStyle(el);
      if ((s.animationName && s.animationName !== "none") || /spinner|loading|progress/i.test(el.getAttribute("class") || "")) {
        out.spinner = true;
        break;
      }
    }
  }
  return out;
};

/**
 * Scrolls the real scroll container to the bottom. SELF-CONTAINED.
 *
 * The first run of this probe called window.scrollTo() and observed
 * scrollY staying 0: Instagram's settings pages keep their scrolling in an
 * INNER div (the app shell), so the window never moves. This finds the
 * deepest element whose computed overflowY is auto/scroll and whose content
 * overflows (the same heuristic as the agent's DIALOG_SCROLL), preferring
 * one on the CF panel's ancestor chain, and scrolls IT.
 */
const SCROLL_PAGE = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const isScrollable = (el) => {
    const s = getComputedStyle(el);
    return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1;
  };
  const tag = (el) => el?.tagName.toLowerCase() + (el?.className ? "." + String(el.className).slice(0, 40) : "");

  // The CF panel, found as in READ_ALL_ROWS.
  const text = (el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  let panel = null;
  const candidates = [];
  for (const el of document.querySelectorAll("h1, h2, h3")) {
    if (!/close friend/i.test(text(el))) continue;
    let p = el;
    for (let i = 0; i < 12 && p; i++) {
      if (/don't send notifications/i.test(text(p))) {
        candidates.push(p);
        break;
      }
      p = p.parentElement;
    }
  }
  candidates.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
  panel = candidates[0] ?? null;

  const out = { container: null, windowY: Math.round(window.scrollY), all: [] };

  // Preferred: the first SCROLLABLE ANCESTOR of the panel.
  if (panel) {
    let a = panel.parentElement;
    for (let d = 0; d < 12 && a; d++) {
      if (isScrollable(a)) {
        out.container = { sel: tag(a), clientHeight: a.clientHeight, scrollHeight: a.scrollHeight };
        a.scrollTop = a.scrollHeight;
        out.container.scrollTop = a.scrollTop;
        return out;
      }
      a = a.parentElement;
    }
  }
  // Fallback: all scrollable elements (deepest last) — scroll each.
  for (const el of document.querySelectorAll("*")) {
    if (!isVisible(el) || !isScrollable(el)) continue;
    out.all.push({ sel: tag(el), clientHeight: el.clientHeight, scrollHeight: el.scrollHeight });
    el.scrollTop = el.scrollHeight;
  }
  window.scrollTo(0, document.body.scrollHeight);
  out.windowY = Math.round(window.scrollY);
  return out;
};

async function main() {
  const report = {
    profileDir: userDataDir,
    target: URL_TARGET,
    startedAt: new Date().toISOString(),
    loggedIn: null,
    restricted: null,
    countSeries: [],
    fallbackContainers: null,
    finalCount: null,
    checked: null,
    lastTail: null,
    error: null,
  };
  const finish = (r) => {
    console.log(JSON.stringify(r, null, 2));
    process.exitCode = r.loggedIn === false ? 4 : r.restricted ? 5 : r.error ? 3 : 0;
  };
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: VIEWPORT,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  try {
    await page.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch((error) => {
      report.error = `navigation failed: ${error?.message ?? error}`;
    });
    if (report.error) return finish(report);
    const url = page.url();
    const body = await page.evaluate("document.body ? document.body.innerText.slice(0, 4000) : ''").catch(() => "");
    if (LOGIN_URL_RE.test(url)) {
      report.loggedIn = false;
      report.error = "Not logged in — log in in the open window, then re-run.";
      return finish(report);
    }
    report.loggedIn = true;
    report.restricted = RESTRICTED_URL.test(url) || RESTRICTED_TEXT.test(body ?? "");
    if (report.restricted) {
      report.error = "Restricted/challenge page — stop; do not click past it.";
      return finish(report);
    }

    // Wait for the first batch of rows.
    let read = null;
    const firstDeadline = Date.now() + 30_000;
    while (Date.now() < firstDeadline) {
      read = await page.evaluate(READ_ALL_ROWS).catch(() => null);
      if (read && read.rows.length > 0) break;
      await sleep(500);
    }
    if (!read || read.rows.length === 0) {
      report.error = "Rows never rendered (waited 30s).";
      return finish(report);
    }
    await sleep(2_000); // let any post-hydration batches settle
    read = (await page.evaluate(READ_ALL_ROWS).catch(() => null)) ?? read;
    report.countSeries.push({ i: 0, count: read.rows.length, scrollY: read.scrollY });

    // The lazy-load test: scroll the REAL container to the bottom, wait,
    // re-read. The window itself does not scroll on this page (the app
    // shell keeps it in an inner div) — SCROLL_PAGE finds that container.
    let prev = read.rows.length;
    let stable = 0;
    for (let i = 1; i <= 14 && stable < 2; i++) {
      const scroll = await page.evaluate(SCROLL_PAGE).catch(() => null);
      await sleep(1_500); // human-ish; the modal's lazy load was ~1s
      read = await page.evaluate(READ_ALL_ROWS).catch(() => null);
      if (!read) {
        stable++;
        continue;
      }
      report.countSeries.push({
        i,
        count: read.rows.length,
        container: scroll?.container ?? null,
        scrollBack: scroll?.windowY ?? null,
        spinner: read.spinner ?? false,
        panelHeight: read.panelHeight,
      });
      if (i === 1 && scroll?.all?.length) report.fallbackContainers = scroll.all;
      if (read.rows.length !== prev) stable = 0;
      else stable++;
      prev = read.rows.length;
    }
    // Final read of the settled list (scroll back to top first so the read
    // is of the complete DOM, not a scrolled-away state).
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(1_000);
    const final = await page.evaluate(READ_ALL_ROWS).catch(() => null);
    report.finalCount = final ? final.rows.length : null;
    report.checked = final ? final.rows.filter((r) => r.checked).map((r) => r.username) : null;
    report.lastTail = final ? final.rows.slice(-5).map((r) => r.username) : null;
    await page.screenshot({ path: `${OUT_DIR}/final.png`, fullPage: false }).catch(() => {});
    try {
      writeFileSync(`${OUT_DIR}/rows.json`, JSON.stringify(final?.rows ?? [], null, 1));
    } catch {
      /* best effort */
    }
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
