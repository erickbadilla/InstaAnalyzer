#!/usr/bin/env node
/**
 * Final read-only census probe for the Close Friends page (ADR 0015 Phase 11,
 * step 1; completes probe-close-friends-census.mjs + probe-close-friends-search.mjs
 * + probe-close-friends-filter.mjs, all 2026-11-22).
 *
 * Two things it settles that the earlier runs left open:
 *  1. The COMPLETE rendered list (every row's username + checked state) —
 *     diffed against the account's latest snapshot to confirm whether the
 *     page lists exactly the current followers (census: 200 rows vs 210 in
 *     the 2026-11-21 snapshot).
 *  2. The MATCH-query settled state, observed the right way: the search is
 *     DEBOUNCED (the list is unchanged for ~0.5 s after the last keystroke —
 *     the filter probe's t=30 sample caught exactly that pre-reaction state)
 *     and then the list unmounts to a spinner. A "rows present" sample taken
 *     before the reaction is NOT a settled state. So this probe first waits
 *     for the page to REACT (the spinner), then for the settle (rows or
 *     empty), and records what the filtered state actually shows.
 *
 * STILL read-only: one click on the search box (focus) + typing + clearing.
 * NEVER a row click.
 *
 * Usage: node probe-close-friends-full.mjs [userDataDir]
 * Prints a JSON report; also writes the full row list to full-list.json.
 */
import { writeFileSync } from "node:fs";

import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const URL_TARGET = "https://www.instagram.com/accounts/close_friends/";
const VIEWPORT = { width: 1280, height: 900 };
const OUT_DIR = "/tmp/close-friends-full";

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Reads EVERY rendered row. SELF-CONTAINED (runs in the page). All rows are
 * in the DOM at once (no inner scroller), so no scrolling is needed for a
 * read — getBoundingClientRect works for off-viewport rows.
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
  const out = { url: location.href, rows: [], spinner: null, panelHeading: null };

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
  let index = 0;
  for (const row of rowDivs) {
    const rr = row.getBoundingClientRect();
    const key = Math.round(rr.top) + ":" + Math.round(rr.left);
    if (seen.has(key)) continue;
    seen.add(key);
    const spans = [...row.querySelectorAll("span")].filter((s) => isVisible(s));
    const boldSpan = spans.find((s) => Number(getComputedStyle(s).fontWeight) >= 600 && USERNAME.test(text(s).toLowerCase().replace(/^@/, "")));
    const nameSpan = spans.find((s) => {
      const t = text(s);
      if (!t || t.length < 2 || t.length > 120) return false;
      if (Number(getComputedStyle(s).fontWeight) >= 600) return false;
      if (USERNAME.test(t.toLowerCase().replace(/^@/, ""))) return false;
      return true;
    });
    const kids = [...row.children].filter(isVisible);
    const circleContainer = kids.slice(-1)[0];
    const circleBtn = circleContainer ? circleContainer.querySelector("[role='button']") : null;
    const circleIcon = circleBtn ? circleBtn.querySelector("div") : null;
    const circleStyle = circleIcon ? (circleIcon.getAttribute("style") || "") : "";
    const mask = (circleStyle.match(/mask-image:\s*url\(["']?([^"')]+)/i) || [])[1] || null;
    out.rows.push({
      i: index++,
      username: boldSpan ? text(boldSpan).slice(0, 40) : null,
      fullName: nameSpan ? text(nameSpan).slice(0, 120) : null,
      checked: mask ? /circle-check__filled/i.test(mask) : null,
      top: Math.round(rr.top),
    });
  }

  // Spinner state (below the search box).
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
        out.spinner = { tag: el.tagName.toLowerCase(), width: Math.round(r.width), height: Math.round(r.height) };
        break;
      }
    }
  }
  out.panelHeading = "close friends";
  return out;
};

/**
 * The filter observation, done right:
 *  1. wait for the REACTION — the page swaps the list for a spinner (the
 *     debounce is ~0.5 s; before that, "rows present" means "not yet");
 *  2. then wait for the SETTLE — rows (the filtered list) or empty.
 * A sample is terminal only AFTER the reaction has been seen (or on deadline).
 */
async function observeFilter(page, { reactDeadlineMs = 10_000, settleDeadlineMs = 30_000, pollMs = 250 } = {}) {
  const t0 = Date.now();
  const out = { reactionMs: null, reactionSeen: false, settled: null, timeline: [] };

  // Phase 1: wait for the spinner (the reaction).
  const reactDeadline = Date.now() + reactDeadlineMs;
  while (Date.now() < reactDeadline) {
    const p = await page.evaluate(READ_ALL_ROWS).catch(() => null);
    if (p) {
      out.timeline.push({ t: Date.now() - t0, phase: "react", rowCount: p.rows.length, spinner: p.spinner ? true : false });
      if (p.spinner) {
        out.reactionMs = Date.now() - t0;
        out.reactionSeen = true;
        break;
      }
    }
    await sleep(pollMs);
  }
  if (!out.reactionSeen) {
    out.settled = "no-reaction-within-deadline";
    return out;
  }

  // Phase 2: wait for the settle — rows back, or a stable empty list.
  const settleDeadline = Date.now() + settleDeadlineMs;
  let emptyStable = 0;
  while (Date.now() < settleDeadline) {
    const p = await page.evaluate(READ_ALL_ROWS).catch(() => null);
    if (p) {
      const s = { t: Date.now() - t0, phase: "settle", rowCount: p.rows.length, spinner: p.spinner ? true : false };
      out.timeline.push(s);
      if (p.rows.length > 0) {
        out.settled = { state: "rows", rowCount: p.rows.length, usernames: p.rows.map((r) => r.username).slice(0, 15), checked: p.rows.map((r) => r.checked).slice(0, 15) };
        return out;
      }
      if (!p.spinner) {
        emptyStable++;
        if (emptyStable >= 4) {
          out.settled = { state: "empty", rowCount: 0, panelText: (p.rows[0] ? "" : null) };
          return out;
        }
      } else {
        emptyStable = 0;
      }
    }
    await sleep(pollMs * 2);
  }
  out.settled = "deadline";
  return out;
}

async function main() {
  const report = {
    profileDir: userDataDir,
    target: URL_TARGET,
    startedAt: new Date().toISOString(),
    loggedIn: null,
    restricted: null,
    hydrationMs: null,
    fullList: null,
    checkedUsernames: null,
    filterObservation: null,
    afterClear: null,
    error: null,
  };
  const finish = (r) => {
    try {
      if (r.fullList) writeFileSync(`${OUT_DIR}/full-list.json`, JSON.stringify(r.fullList, null, 1));
    } catch {
      /* best effort */
    }
    console.log(JSON.stringify(r, null, 2));
    process.exitCode = r.loggedIn === false ? 4 : r.restricted ? 5 : r.error ? 3 : 0;
  };
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: VIEWPORT,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  try {
    const t0 = Date.now();
    await page.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch((error) => {
      report.error = `navigation failed: ${error?.message ?? error}`;
    });
    if (report.error) return finish(report);

    const url = page.url();
    const body = await page.evaluate("document.body ? document.body.innerText.slice(0, 4000) : ''").catch(() => "");
    if (LOGIN_URL_RE.test(url)) {
      report.loggedIn = false;
      report.error = "Not logged in — log in in the open window, then re-run the probe.";
      return finish(report);
    }
    report.loggedIn = true;
    report.restricted = RESTRICTED_URL.test(url) || RESTRICTED_TEXT.test(body ?? "");
    if (report.restricted) {
      report.error = "Restricted/challenge page — stop; do not click past it.";
      return finish(report);
    }

    // Bounded wait for the full list, then read EVERY row.
    let all = null;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const p = await page.evaluate(READ_ALL_ROWS).catch(() => null);
      if (p && p.rows.length > 0) {
        all = p;
        break;
      }
      await sleep(500);
    }
    report.hydrationMs = Date.now() - t0;
    if (!all) {
      report.error = "Rows never rendered (waited 45s).";
      return finish(report);
    }
    // Re-read once more to confirm stability (lazy batches, if any, would show up).
    await sleep(2_000);
    const recheck = await page.evaluate(READ_ALL_ROWS).catch(() => null);
    all = recheck && recheck.rows.length >= all.rows.length ? recheck : all;
    report.fullList = all.rows;
    report.checkedUsernames = all.rows.filter((r) => r.checked).map((r) => r.username);
    await page.screenshot({ path: `${OUT_DIR}/00-baseline.png` }).catch(() => {});

    // Focus the search box, type a match, observe reaction→settle.
    const box = await page.evaluate(() => {
      const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
      const text = (el) => normalize(el.innerText || el.textContent);
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden";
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
      const panel = candidates[0].panel;
      const inputs = [...panel.querySelectorAll("input, textarea")].filter(isVisible);
      const target = inputs.find((i) => /search/i.test(i.getAttribute("placeholder") || "")) || inputs[0];
      if (!target) return null;
      const r = target.getBoundingClientRect();
      return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
    }).catch(() => null);
    if (!box) {
      report.error = "No search box locatable.";
      return finish(report);
    }
    const topUser = all.rows[0]?.username;
    await page.mouse.click(box.cx, box.cy);
    await sleep(500);
    await page.keyboard.type(topUser, { delay: 60 });
    report.filterObservation = await observeFilter(page);
    report.filterObservation.query = topUser;
    await page.screenshot({ path: `${OUT_DIR}/10-match-settled.png` }).catch(() => {});

    // Clear and confirm the full list returns.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    const clearT0 = Date.now();
    let restored = null;
    const clearDeadline = Date.now() + 30_000;
    let emptyStable = 0;
    while (Date.now() < clearDeadline) {
      const p = await page.evaluate(READ_ALL_ROWS).catch(() => null);
      if (p) {
        if (p.rows.length > 0 && !p.spinner) {
          restored = { rowCount: p.rows.length, first: p.rows[0]?.username, last: p.rows[p.rows.length - 1]?.username };
          break;
        }
        if (p.rows.length === 0 && !p.spinner) {
          emptyStable++;
          if (emptyStable >= 4) break;
        } else {
          emptyStable = 0;
        }
      }
      await sleep(500);
    }
    report.afterClear = restored ? { ...restored, restoreMs: Date.now() - clearT0 } : "not-restored-within-30s";
    await page.screenshot({ path: `${OUT_DIR}/20-final.png` }).catch(() => {});
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
