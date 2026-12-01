#!/usr/bin/env node
/**
 * Read-only probe: the Close Friends in-panel search's MATCH-query settling
 * (final piece of the ADR 0015 Phase 11 census; follow-ups to
 * probe-close-friends-census.mjs and probe-close-friends-search.mjs).
 *
 * WHY: the search-lifecycle probe's watch early-broke on the spinner's
 * "stability" (a spinner is unchanging, not settled) and the clear superseded
 * the in-flight match fetch — so the MATCH-settled state (filtered rows?
 * dropdown? full list?) was inferred, not observed. This probe types a match
 * and polls until the rows REAPPEAR (or a 30 s deadline) — a spinner is not a
 * terminal state here.
 *
 * STILL read-only: one click on the search box (focus) + typing + clearing.
 * NEVER a row click.
 *
 * Usage: node probe-close-friends-filter.mjs [userDataDir]
 */
import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const URL_TARGET = "https://www.instagram.com/accounts/close_friends/";
const VIEWPORT = { width: 1280, height: 900 };
const OUT_DIR = "/tmp/close-friends-filter";

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** SELF-CONTAINED page function (Playwright serializes its own body only). */
const PANEL_READ = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const text = (el) => normalize(el.innerText || el.textContent);
  const out = { url: location.href, rowCount: 0, usernames: [], spinner: null, panelText: null };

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
  const seen = new Set();
  for (const row of rows) {
    const rr = row.getBoundingClientRect();
    const key = Math.round(rr.top) + ":" + Math.round(rr.left);
    if (seen.has(key)) continue;
    seen.add(key);
    out.rowCount++;
    const spans = [...row.querySelectorAll("span")].filter((s) => isVisible(s));
    const boldSpan = spans.find((s) => Number(getComputedStyle(s).fontWeight) >= 600 && USERNAME.test(text(s).toLowerCase().replace(/^@/, "")));
    if (boldSpan && out.usernames.length < 10) out.usernames.push(text(boldSpan).slice(0, 40));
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
        out.spinner = { tag: el.tagName.toLowerCase(), width: Math.round(r.width), height: Math.round(r.height) };
        break;
      }
    }
  }
  out.panelText = (panel.innerText || "").slice(0, 300);
  return out;
};

/** Poll until rows reappear (a spinner is NOT terminal) or deadline. */
async function waitUntilRowsOrEmpty(page, { deadlineMs = 30_000, pollMs = 1_000 } = {}) {
  const timeline = [];
  const t0 = Date.now();
  let lastKey = null;
  let stable = 0;
  for (;;) {
    const p = await page.evaluate(PANEL_READ).catch(() => null);
    const s = p
      ? { rowCount: p.rowCount, usernames: p.usernames, spinner: p.spinner ? `svg:${p.spinner.width}` : null }
      : { gone: true };
    timeline.push({ t: Date.now() - t0, ...s });
    const key = JSON.stringify(s);
    stable = key === lastKey ? stable + 1 : 0;
    lastKey = key;
    // Terminal states: rows present, or (no rows AND no spinner = settled empty).
    const terminal = !!(s.rowCount ?? 0) > 0 || ((s.rowCount ?? 0) === 0 && !s.spinner && !s.gone);
    if (terminal || stable >= 3 || Date.now() - t0 > deadlineMs) break;
    await sleep(pollMs);
  }
  const dedup = timeline.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(timeline[i - 1]));
  return { settledMs: dedup.length ? dedup[dedup.length - 1].t : null, timeline: dedup };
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
    matchSettled: null,
    afterClear: null,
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

    // Bounded wait for the baseline list.
    let ready = null;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const p = await page.evaluate(PANEL_READ).catch(() => null);
      if (p && p.rowCount > 0) {
        ready = { rowCount: p.rowCount, usernames: p.usernames };
        break;
      }
      await sleep(500);
    }
    report.hydrationMs = Date.now() - t0;
    report.baseline = ready;
    if (!ready) {
      report.error = "Rows never rendered (waited 45s).";
      return finish(report);
    }

    // Focus the search box (a read gesture).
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

    // Type a match (the top row's username) and wait for the rows to return.
    await page.mouse.click(box.cx, box.cy);
    await sleep(500);
    const query = ready.usernames[0];
    await page.keyboard.type(query, { delay: 60 });
    report.matchSettled = await waitUntilRowsOrEmpty(page, { deadlineMs: 30_000 });
    await page.screenshot({ path: `${OUT_DIR}/10-match-settled.png` }).catch(() => {});

    // Clear and wait for the full list.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    report.afterClear = await waitUntilRowsOrEmpty(page, { deadlineMs: 30_000 });
    await page.screenshot({ path: `${OUT_DIR}/20-final.png` }).catch(() => {});
    report.finalRead = await page.evaluate(PANEL_READ).catch(() => null);
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
