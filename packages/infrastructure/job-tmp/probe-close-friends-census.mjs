#!/usr/bin/env node
/**
 * Read-only census probe for the Close Friends page (spec §13.5.1, ADR 0015
 * Phase 11 step 1).
 *
 * Launches headed Chromium on the account's existing persistent profile,
 * navigates to https://www.instagram.com/accounts/close_friends/, and reads
 * the page — it NEVER performs an account-changing click (no remove, no add,
 * no commit). The only clicks are read gestures a person would make:
 * opening the panel's own search box and typing a no-match query to see
 * what renders (the same discipline the story-page probes use).
 *
 * Usage: node probe-close-friends-census.mjs [userDataDir]
 * Prints a JSON report on stdout; exits non-zero if it cannot complete.
 *
 * Honest scope: commit semantics of the row clicks are NOT probeable
 * read-only — the census records the affordances, the state encoding, and
 * the hydration race; the supervised flow's read-backs confirm commit
 * behavior live.
 */
import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const URL_TARGET = "https://www.instagram.com/accounts/close_friends/";
const VIEWPORT = { width: 1280, height: 900 };

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(page, fn, { deadlineMs = 20_000, pollMs = 500 } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

/** What renders in the MAIN PANEL, in one shot. Read-only. */
const SNAPSHOT = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const text = (el) => normalize(el.innerText || el.textContent);
  const out = { url: location.href, title: document.title || null, panel: null, rows: [], searchBox: null, capText: null, doneBar: null, scroller: null };

  // The main column: for each "Close friends" heading, walk up to the
  // smallest ancestor holding BOTH the heading and the unique subtitle
  // text — then keep the candidate whose panel is narrowest (the main
  // column is ~706px; the app shell is ~1177px).
  const candidates = [];
  for (const el of document.querySelectorAll("h1, h2, h3")) {
    if (!/close friend/i.test(text(el))) continue;
    let p = el;
    for (let i = 0; i < 12 && p; i++) {
      if (/don't send notifications/i.test(text(p))) {
        candidates.push({ heading: el, panel: p });
        break;
      }
      p = p.parentElement;
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.panel.getBoundingClientRect().width - b.panel.getBoundingClientRect().width);
  const { heading, panel } = candidates[0];

  const r = panel.getBoundingClientRect();
  out.panel = {
    heading: text(heading).slice(0, 200),
    width: Math.round(r.width),
    height: Math.round(r.height),
    subtitle: (() => {
      const el = [...panel.querySelectorAll("*")].find((el2) => /don't send notifications/i.test(text(el2)));
      return el ? text(el).slice(0, 400) : null;
    })(),
  };

  // The panel's own search box: the <input> INSIDE the panel with a Search placeholder.
  const panelInputs = [...panel.querySelectorAll("input, textarea")].filter(isVisible);
  const searchInput = panelInputs.find((i) => /search/i.test(i.getAttribute("placeholder") || "") || /search/i.test(i.getAttribute("aria-label") || "")) || panelInputs[0] || null;
  out.searchBox = searchInput
    ? {
        tag: searchInput.tagName.toLowerCase(),
        placeholder: (searchInput.getAttribute("placeholder") || "").slice(0, 120) || null,
        ariaLabel: (searchInput.getAttribute("aria-label") || "").slice(0, 120) || null,
        type: searchInput.getAttribute("type") || null,
        width: Math.round(searchInput.getBoundingClientRect().width),
        height: Math.round(searchInput.getBoundingClientRect().height),
      }
    : null;

  // The clickable rows: the element with cursor:pointer + space-between + an img.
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
  for (const row of rows.slice(0, 12)) {
    const rr = row.getBoundingClientRect();
    const key = Math.round(rr.top) + ":" + Math.round(rr.left);
    if (seen.has(key)) continue;
    seen.add(key);
    // Bold username span (font-weight >= 600), the gray name span (< 600).
    const spans = [...row.querySelectorAll("span")].filter((s) => isVisible(s));
    const boldSpan = spans.find((s) => Number(getComputedStyle(s).fontWeight) >= 600 && USERNAME.test(text(s).toLowerCase().replace(/^@/, "")));
    const nameSpan = spans.find((s) => {
      const t = text(s);
      if (!t || t.length < 2 || t.length > 120) return false;
      if (Number(getComputedStyle(s).fontWeight) >= 600) return false;
      if (USERNAME.test(t.toLowerCase().replace(/^@/, ""))) return false;
      return isVisible(s);
    });
    // The circle: the row's rightmost visible child → its inner role=button div.
    const kids = [...row.children].filter(isVisible);
    const circleContainer = kids.slice(-1)[0];
    const circleBtn = circleContainer ? circleContainer.querySelector("[role='button']") : null;
    const circleIcon = circleBtn ? circleBtn.querySelector("div") : null;
    const circleStyle = circleIcon ? (circleIcon.getAttribute("style") || "") : null;
    const mask = circleStyle ? (circleStyle.match(/mask-image:\s*url\(["']?([^"')]+)/i) || [])[1] : null;
    const bg = circleStyle ? (circleStyle.match(/background-color:\s*([^;]+)/i) || [])[1] : null;
    out.rows.push({
      username: boldSpan ? text(boldSpan).slice(0, 40) : null,
      fullName: nameSpan ? text(nameSpan).slice(0, 120) : null,
      checked: mask ? /circle-check__filled/i.test(mask) : null,
      circle: {
        role: circleBtn ? circleBtn.getAttribute("role") : null,
        ariaLabel: circleBtn ? (circleBtn.getAttribute("aria-label") || "").slice(0, 120) : null,
        mask: mask ? mask.replace(/^https?:\/\/[^/]+/i, "").slice(0, 160) : null,
        backgroundColor: bg ? bg.trim() : null,
        width: circleIcon ? Math.round(circleIcon.getBoundingClientRect().width) : null,
        height: circleIcon ? Math.round(circleIcon.getBoundingClientRect().height) : null,
      },
      width: Math.round(rr.width),
      height: Math.round(rr.height),
      top: Math.round(rr.top),
    });
  }

  // The cap display: a counter with 5,000 / a "of" pattern in the panel.
  const panelText = panel.innerText || "";
  const capMatch = panelText.match(/([0-9,]+)\s*(?:of|\/)\s*(?:5[,]?000|5000)/i);
  out.capText = capMatch ? capMatch[0].slice(0, 120) : null;

  // A Done/Save/Submit bar in the panel.
  for (const el of panel.querySelectorAll("button, [role='button']")) {
    const t = text(el).toLowerCase();
    if (/^(done|save|submit|finish|apply)$/i.test(t) && isVisible(el)) {
      out.doneBar = t;
      break;
    }
  }

  // Does the main column scroll internally, or is it the window?
  const scrollers = [...panel.querySelectorAll("*")].filter((el) => {
    if (!isVisible(el)) return false;
    if (el.scrollHeight > el.clientHeight + 10 && el.clientHeight >= 300) return true;
    return false;
  });
  out.scroller = scrollers.length
    ? { tag: scrollers[scrollers.length - 1].tagName.toLowerCase(), scrollHeight: scrollers[scrollers.length - 1].scrollHeight, clientHeight: scrollers[scrollers.length - 1].clientHeight }
    : null;

  if (!out.searchBox && !out.panel) return null;
  return out;
};

/** What the panel's search box renders for a no-match query. */
const ADD_QUERY_RESULTS = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const candidates = [];
  for (const el of document.querySelectorAll("h1, h2, h3")) {
    if (!/close friend/i.test(normalize(el.innerText || ""))) continue;
    let p = el;
    for (let i = 0; i < 12 && p; i++) {
      if (/don't send notifications/i.test(normalize(p.innerText || ""))) {
        candidates.push({ panel: p });
        break;
      }
      p = p.parentElement;
    }
  }
  const panel = candidates.sort((a, b) => a.panel.getBoundingClientRect().width - b.panel.getBoundingClientRect().width)[0]?.panel || document.body;
  // Any text element in the panel that is NOT a row (the no-results message).
  const dropdowns = [];
  for (const el of panel.querySelectorAll("*")) {
    if (!isVisible(el)) continue;
    const t = normalize(el.innerText || el.textContent);
    if (t.length < 10 || t.length > 400) continue;
    if (!/no results|try|not found|couldn't|no match/i.test(t)) continue;
    if (el.querySelectorAll("*").length > 4) continue; // skip containers
    dropdowns.push({ text: t.slice(0, 300) });
  }
  return { dropdowns: dropdowns.slice(0, 5) };
};

async function main() {
  const report = {
    profileDir: userDataDir,
    target: URL_TARGET,
    startedAt: new Date().toISOString(),
    loggedIn: null,
    restricted: null,
    url: null,
    title: null,
    hydrationMs: null,
    snapshot: null,
    snapshotAfterScroll: null,
    noMatchQuery: null,
    error: null,
  };
  // Single exit path: always print the report; the process exits naturally
  // (the finally closes the browser) with the right non-zero code.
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

    const body = await page.evaluate("document.body ? document.body.innerText.slice(0, 4000) : ''").catch(() => "");
    const url = page.url();
    report.url = url;
    report.title = await page.title().catch(() => null);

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

    // Bounded wait for the panel to render its search box.
    const ready = await until(page, SNAPSHOT, { deadlineMs: 20_000, pollMs: 500 });
    report.hydrationMs = Date.now() - t0;
    report.snapshot = ready;
    if (!ready || !ready.searchBox) {
      report.error = "Page never rendered a search box (waited 20s).";
      return finish(report);
    }

    // Scroll the page to the bottom (read gesture) to surface the rows —
    // they render lazily on scroll (observed: ~1s per 60px-row batch).
    await page.evaluate("window.scrollTo(0, document.body.scrollHeight)").catch(() => {});
    await sleep(1_500);
    const afterScroll = await page.evaluate(SNAPSHOT).catch(() => null);
    report.snapshotAfterScroll = afterScroll;

    // Scroll back to the top (read gesture) so the search box is clickable.
    await page.evaluate("window.scrollTo(0, 0)").catch(() => {});
    await sleep(800);

    // The add flow: click the panel's search box and type a no-match query.
    const add = afterScroll?.searchBox ?? ready.searchBox;
    if (add) {
      const box = await page.evaluate(() => {
        const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
        const text = (el) => normalize(el.innerText || el.textContent);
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
        const inputs = [...panel.querySelectorAll("input, textarea")].filter((el) => {
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return false;
          const s = getComputedStyle(el);
          return s.display !== "none" && s.visibility !== "hidden";
        });
        const target = inputs.find((i) => /search/i.test(i.getAttribute("placeholder") || "") || /search/i.test(i.getAttribute("aria-label") || "")) || inputs[0];
        if (!target) return null;
        const r = target.getBoundingClientRect();
        return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, tag: target.tagName.toLowerCase() };
      }).catch(() => null);
      if (box) {
        try {
          await page.mouse.click(box.cx, box.cy);
          await sleep(500);
          await page.keyboard.type("zzz_census_nonexistent_000", { delay: 60 });
          await sleep(2_000);
          report.noMatchQuery = await page.evaluate(ADD_QUERY_RESULTS).catch(() => null);
          // Clear the query (read gesture: restore the page).
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.press("Delete");
          await sleep(500);
        } catch (error) {
          report.noMatchQuery = { error: String(error?.message ?? error).slice(0, 200) };
        }
      }
    }
    await page.screenshot({ path: "/tmp/close-friends-census/probe-screenshot.png" }).catch(() => {});
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
