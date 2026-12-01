#!/usr/bin/env node
/**
 * Read-only probe of the Close Friends page's IN-PANEL SEARCH BOX lifecycle
 * (spec §13.5.1, ADR 0015 Phase 11 step 1, follow-up to
 * probe-close-friends-census.mjs, census 2026-11-22).
 *
 * WHY: the census's final screenshot showed a LOADING SPINNER where the rows
 * had been, after a no-match query was typed and cleared — and the no-match
 * capture found no "no results" text. The supervised reconciliation's
 * re-anchoring discipline (search → pin row → read → clear) needs the exact
 * lifecycle: does the box filter the list in place, what does a no-match
 * render, how long does a settled state take, and does clearing restore the
 * full list?
 *
 * STILL read-only: the only interactions are typing into the page's own
 * search box (a read gesture a person makes) and clicking it to focus.
 * NEVER a row click (a row click commits a membership change on this page).
 *
 * NOTE (Playwright): page.evaluate serializes a function's OWN body — a
 * wrapper closing over a module-scope helper throws ReferenceError in the
 * page. Every evaluate below passes a self-contained function (PANEL_READ),
 * and all derivation happens on the Node side.
 *
 * Usage: node probe-close-friends-search.mjs [userDataDir]
 * Prints a JSON report on stdout; exits non-zero if it cannot complete.
 */
import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const URL_TARGET = "https://www.instagram.com/accounts/close_friends/";
const VIEWPORT = { width: 1280, height: 900 };
const OUT_DIR = "/tmp/close-friends-search";

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One row read of the main panel. SELF-CONTAINED (runs inside the page). */
const PANEL_READ = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const text = (el) => normalize(el.innerText || el.textContent);
  const out = { url: location.href, rowCount: null, firstUsernames: [], spinner: null, searchInput: null, panelText: null, noResults: null };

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

  const USERNAME = /^[a-z0-9._]{1,30}$/;
  const rows = [...panel.querySelectorAll("div")].filter((el) => {
    const style = el.getAttribute("style") || "";
    if (!/cursor:\s*pointer/.test(style)) return false;
    if (!/space-between/.test(style)) return false;
    const rr = el.getBoundingClientRect();
    if (rr.width < 400 || rr.height < 30 || rr.height > 120) return false;
    if (!el.querySelector("img")) return false;
    return isVisible(el);
  });
  out.rowCount = rows.length;
  const seen = new Set();
  for (const row of rows) {
    const rr = row.getBoundingClientRect();
    const key = Math.round(rr.top) + ":" + Math.round(rr.left);
    if (seen.has(key)) continue;
    seen.add(key);
    const spans = [...row.querySelectorAll("span")].filter((s) => isVisible(s));
    const boldSpan = spans.find((s) => Number(getComputedStyle(s).fontWeight) >= 600 && USERNAME.test(text(s).toLowerCase().replace(/^@/, "")));
    if (boldSpan) out.firstUsernames.push(text(boldSpan).slice(0, 40));
    if (out.firstUsernames.length >= 5) break;
  }

  // A loading spinner: a small element with a CSS animation, below the search box.
  const searchInput = [...panel.querySelectorAll("input, textarea")].find((i) => isVisible(i) && /search/i.test(i.getAttribute("placeholder") || "")) || null;
  if (searchInput) {
    const boxTop = searchInput.getBoundingClientRect().bottom;
    out.searchInput = true;
    spinners: for (const el of panel.querySelectorAll("div, img, svg")) {
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.width > 80 || r.height < 12 || r.height > 80) continue;
      if (r.top < boxTop + 20) continue; // above/inside the box: not the list spinner
      if (!isVisible(el)) continue;
      const s = getComputedStyle(el);
      const anim = s.animationName && s.animationName !== "none";
      const cls = (el.getAttribute("class") || "").toLowerCase();
      const isAnimated = anim || /spinner|loading|progress/.test(cls) || (el.tagName === "IMG" && /spinner|loading|progress/.test(el.getAttribute("src") || ""));
      if (isAnimated) {
        out.spinner = {
          tag: el.tagName.toLowerCase(),
          cls: (el.getAttribute("class") || "").slice(0, 120),
          animationName: s.animationName || null,
          width: Math.round(r.width),
          height: Math.round(r.height),
          top: Math.round(r.top),
        };
        break spinners;
      }
    }
  }

  const body = panel.innerText || "";
  out.panelText = body.slice(0, 400);
  const m = body.match(/[^\n]{0,80}(no results|try|not found|couldn|no match|nothing)[^\n]{0,80}/i);
  out.noResults = m ? m[0].trim() : null;
  return out;
};

/** Node-side: poll PANEL_READ until the list has rows (bounded). */
async function untilRows(page, { deadlineMs = 60_000, pollMs = 1_000 } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const p = await page.evaluate(PANEL_READ).catch(() => null);
    if (p && p.rowCount > 0) return { rowCount: p.rowCount, firstUsernames: p.firstUsernames, searchInput: p.searchInput, spinner: p.spinner, noResults: p.noResults };
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

/** Node-side: sample the list state for change detection. */
function toSample(p) {
  if (!p) return { gone: true };
  return {
    gone: false,
    rowCount: p.rowCount,
    firstUsernames: p.firstUsernames,
    spinner: p.spinner ? `${p.spinner.tag}:${p.spinner.width}x${p.spinner.height}:${p.spinner.animationName ?? ""}` : null,
    noResults: p.noResults,
    url: p.url,
  };
}

/** Bounded watch: sample until stable for `stable` consecutive samples or deadline. */
async function watch(page, label, { deadlineMs = 25_000, pollMs = 500, stable = 3, maxSamples = 50 } = {}) {
  const timeline = [];
  const t0 = Date.now();
  let lastKey = null;
  let stableCount = 0;
  for (let i = 0; i < maxSamples && Date.now() - t0 < deadlineMs; i++) {
    const p = await page.evaluate(PANEL_READ).catch(() => null);
    const s = toSample(p);
    timeline.push({ t: Date.now() - t0, ...s });
    const key = JSON.stringify(s);
    if (key === lastKey) stableCount++;
    else stableCount = 0;
    lastKey = key;
    if (stableCount >= stable - 1) break; // settled
    await sleep(pollMs);
  }
  // Dedupe consecutive identical entries for readability.
  const dedup = timeline.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(timeline[i - 1]));
  return { label, settledMs: dedup.length ? dedup[dedup.length - 1].t : null, timeline: dedup };
}

async function main() {
  const report = {
    profileDir: userDataDir,
    target: URL_TARGET,
    startedAt: new Date().toISOString(),
    loggedIn: null,
    restricted: null,
    hydrationMs: null,
    baseline: null,
    phases: [],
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

    const ready = await untilRows(page, { deadlineMs: 45_000, pollMs: 500 });
    report.hydrationMs = Date.now() - t0;
    report.baseline = ready;
    if (!ready) {
      report.failureRead = await page.evaluate(PANEL_READ).catch(() => null);
      report.url = page.url();
      report.title = await page.title().catch(() => null);
      await page.screenshot({ path: `${OUT_DIR}/99-rows-never-rendered.png` }).catch(() => {});
      report.error = "Rows never rendered (waited 45s).";
      return finish(report);
    }
    await page.screenshot({ path: `${OUT_DIR}/00-baseline.png` }).catch(() => {});

    // Locate + focus the search box (a read gesture).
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
      report.error = "No search box locatable — cannot probe its lifecycle.";
      return finish(report);
    }

    const noMatchQuery = "zzz_census_nonexistent_000";
    const matchQuery = ready.firstUsernames[0];

    // Phase A: a MATCHING query (the top row's username).
    await page.mouse.click(box.cx, box.cy);
    await sleep(500);
    await page.keyboard.type(matchQuery, { delay: 60 });
    report.phases.push(await watch(page, `type-match:${matchQuery}`, { deadlineMs: 20_000 }));
    await page.screenshot({ path: `${OUT_DIR}/10-match-settled.png` }).catch(() => {});

    // Phase B: clear → the full list must come back.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    report.phases.push(await watch(page, "clear-after-match", { deadlineMs: 20_000 }));
    await page.screenshot({ path: `${OUT_DIR}/20-after-clear.png` }).catch(() => {});

    // Phase C: the no-match query (what the census left on a spinner).
    await page.keyboard.type(noMatchQuery, { delay: 60 });
    report.phases.push(await watch(page, `type-nomatch:${noMatchQuery}`, { deadlineMs: 20_000 }));
    await page.screenshot({ path: `${OUT_DIR}/30-nomatch-settled.png` }).catch(() => {});

    // Phase D: clear again → full list back (the state the census caught mid-spinner).
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    report.phases.push(await watch(page, "clear-after-nomatch", { deadlineMs: 25_000 }));
    await page.screenshot({ path: `${OUT_DIR}/40-final.png` }).catch(() => {});

    report.finalRead = await page.evaluate(PANEL_READ).catch(() => null);
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
