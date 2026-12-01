#!/usr/bin/env node
/**
 * Definitive read-only probe: what does the account's LIVE FOLLOWERS modal
 * contain, versus the Close Friends page's rendered rows?
 *
 * Background (ADR 0015, 2026-11-22): the CF page census rendered 200 rows,
 * 199 of which are in the account's FOLLOWING snapshot (234) — while the
 * snapshot's followers (210) overlapped the page by only 158. Two readings
 * are possible:
 *   (a) the page is a checklist of the people the account FOLLOWS (the
 *       long-standing platform model; the 200 vs 234 gap is a render cap), or
 *   (b) the page lists all FOLLOWERS and the 11-21 snapshot is stale (churn).
 * The user believes (b). This probe settles it the same way the app's collect
 * does: open the account's OWN profile, read the live header counts, trusted-
 * click the followers count (a read gesture a person would make), scroll the
 * modal to the bottom, and read EVERY row — then the report is diffed against
 * the CF page's 200 rows (probe-close-friends-full.mjs, same day) and the
 * snapshot.
 *
 * Still read-only: one click on the followers COUNT (opens a modal — the
 * stock collect gesture), scrolls, an Escape. NEVER a row click, never a
 * follow/unfollow.
 *
 * In-page functions are inlined SELF-CONTAINED copies of the agent's
 * heuristics (playwright-agent.mjs READ_PROFILE / LOCATE_LIST_LABEL /
 * DIALOG_PROBE / DIALOG_TITLE / DIALOG_EXTRACT / DIALOG_SCROLL).
 * `page.evaluate` serializes a function's own body: a wrapper that closes
 * over a module-scope helper throws ReferenceError in-page — the gotcha that
 * burned the earlier CF probes.
 *
 * Usage: node probe-close-friends-followers.mjs [userDataDir] [handle]
 * Prints a JSON report; also writes the full follower list to followers-list.json.
 */
import { writeFileSync } from "node:fs";

import { chromium } from "playwright";

const userDataDir =
  process.argv[2] ??
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";
const HANDLE = process.argv[3] ?? "erickbadilla_";
const URL_TARGET = `https://www.instagram.com/${HANDLE}/`;
const VIEWPORT = { width: 1280, height: 900 };
const OUT_DIR = "/tmp/close-friends-followers";

const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- In-page, self-contained (the agent's heuristics, inlined) ----------

const READ_PROFILE = () => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const parseStat = (raw) => {
    let t = (raw || "").toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
    if (t === "") return null;
    const m = t.match(/^(\d+(?:\.\d+)?)(k|m)?\s*(followers?|following|posts?)?/);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return null;
    const mult = m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1;
    return { value: Math.round(n * mult), label: m[3] ? m[3].replace(/s$/, "") : null };
  };
  let followersTotal = null;
  let followingTotal = null;
  const candidates = document.querySelectorAll("h1, h2, h3, span, div, a, button");
  for (const el of candidates) {
    const own = normalize(el.textContent);
    if (own.length === 0 || own.length > 24) continue;
    const stat = parseStat(own);
    if (!stat) continue;
    if (stat.label) {
      if (stat.label === "follower" && followersTotal === null) followersTotal = stat.value;
      else if (stat.label === "following" && followingTotal === null) followingTotal = stat.value;
      if (followersTotal !== null && followingTotal !== null) break;
      continue;
    }
    let context = own;
    let sib = el.nextElementSibling;
    for (let i = 0; i < 2 && sib; i++) {
      context += " " + normalize(sib.textContent);
      sib = sib.nextElementSibling;
    }
    const hasFollowers = /followers/.test(context);
    const hasFollowing = /following/.test(context);
    if (hasFollowers && !hasFollowing && followersTotal === null) followersTotal = stat.value;
    if (hasFollowing && !hasFollowers && followingTotal === null) followingTotal = stat.value;
    if (followersTotal !== null && followingTotal !== null) break;
  }
  let self = null;
  const header = document.querySelector("header, [role='banner'], main");
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com")
      return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    if (RESERVED.has(segments[0])) return null;
    if (!USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  if (header) {
    for (const a of header.querySelectorAll("a[href]")) {
      const name = nameFromHref(a.getAttribute("href"));
      if (name) {
        self = name;
        break;
      }
    }
  }
  return { self, followersTotal, followingTotal };
};

const LOCATE_LIST_LABEL = (label) => {
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const word = label.toLowerCase();
  const exact = new RegExp(`^\\d[\\d.,]*[km]?\\s*${word}$`);
  const els = document.querySelectorAll("a, span, div, button, [role='button'], [role='link']");
  let best = null;
  let bestScore = Infinity;
  for (const el of els) {
    const text = normalize(el.textContent);
    if (text.length === 0 || text.length > 24) continue;
    if (!text.includes(word)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const score = (exact.test(text) ? 0 : 1e9) + r.width * r.height;
    if (score <= bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (!best) return { found: false };
  const r = best.getBoundingClientRect();
  return {
    found: true,
    tag: best.tagName,
    text: normalize(best.textContent).slice(0, 24),
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2),
  };
};

const DIALOG_PROBE = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  return { open: dialogs.length > 0 };
};

const DIALOG_TITLE = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  if (!dialogs.length) return null;
  const dialog = dialogs[dialogs.length - 1];
  const heading = dialog.querySelector("header, h1, h2, h3, [role='heading']");
  const text = (heading?.textContent ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? null : text.slice(0, 40).toLowerCase();
};

const DIALOG_EXTRACT = (arg) => {
  const self = arg.self;
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com")
      return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    if (RESERVED.has(segments[0])) return null;
    if (!USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const rowOf = (anchor) => {
    let c = anchor;
    for (let d = 0; d < 10 && c.parentElement; d++) {
      c = c.parentElement;
      const r = c.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 40 && r.height <= 160) return c;
    }
    c = anchor;
    for (let d = 0; d < 6 && c.parentElement; d++) {
      c = c.parentElement;
      if (c.querySelector("[aria-pressed]")) return c;
      if (c.children && c.children.length > 12) return c;
    }
    return c;
  };
  const collectRows = (root) => {
    const out = new Map();
    for (const a of root.querySelectorAll("a[href]")) {
      const username = nameFromHref(a.getAttribute("href"));
      if (!username || out.has(username)) continue;
      const row = rowOf(a);
      let following = null;
      for (const b of row.querySelectorAll("button, [role='button'], [aria-pressed]")) {
        const pressed = b.getAttribute("aria-pressed");
        if (pressed === "true" || pressed === "false") {
          following = pressed === "true";
          break;
        }
      }
      if (following === null) {
        for (const b of row.querySelectorAll("button, [role='button']")) {
          const t = (b.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
          if (t.startsWith("following")) {
            following = true;
            break;
          }
          if (t.startsWith("follow")) {
            following = false;
            break;
          }
        }
      }
      out.set(username, { username, following });
    }
    return out;
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  const main = document.querySelector("main");
  const root = dialogs.length ? dialogs[dialogs.length - 1] : main || document;
  let rows = collectRows(root);
  if (rows.size === 0) rows = main ? collectRows(main) : collectRows(document);
  if (self) rows.delete(self);
  return { open: dialogs.length > 0, count: rows.size, people: [...rows.values()].slice(0, 10000) };
};

const DIALOG_SCROLL = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  if (dialogs.length) {
    const dialog = dialogs[dialogs.length - 1];
    let scroller = null;
    for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
      const s = getComputedStyle(el);
      if (
        (s.overflowY === "auto" || s.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        scroller = el;
      }
    }
    (scroller || dialog).scrollTop = (scroller || dialog).scrollHeight;
    return true;
  }
  window.scrollTo(0, document.body.scrollHeight);
  return false;
};

// ---- Node-side -----------------------------------------------------------

/**
 * Bounded poll with an explicit ACCEPT predicate. The predicate is required
 * because the in-page readers return OBJECTS even when the thing they look
 * for is absent (READ_PROFILE returns {self:null, followersTotal:null} on a
 * not-yet-hydrated shell; LOCATE_LIST_LABEL returns {found:false}). Without
 * a predicate the first poll would "succeed" on the empty object — the
 * flaw that burned the first run of this probe (1577ms early break on a
 * null totals object, before the stats row hydrated).
 */
async function until(page, fn, arg, { deadlineMs = 15_000, pollMs = 300, ok } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const value =
      arg === undefined
        ? await page.evaluate(fn).catch(() => null)
        : await page.evaluate(fn, arg).catch(() => null);
    if (value !== null && value !== undefined && ok(value)) return value;
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

async function main() {
  const report = {
    profileDir: userDataDir,
    handle: HANDLE,
    target: URL_TARGET,
    startedAt: new Date().toISOString(),
    loggedIn: null,
    restricted: null,
    hydrationMs: null,
    header: null,
    dialogTitle: null,
    scrollIterations: 0,
    modalCount: 0,
    followers: [],
    ended: null,
    diagnostic: null,
    error: null,
  };
  const finish = (r) => {
    try {
      if (r.followers?.length) writeFileSync(`${OUT_DIR}/followers-list.json`, JSON.stringify(r.followers, null, 1));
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

    // Bounded wait for the header to hydrate (the stats row renders a few
    // hundred ms after domcontentloaded — never a one-shot read). The
    // predicate checks for the TOTAL, not for an object: the reader returns
    // an object with nulls on a not-yet-hydrated shell.
    const header = await until(page, READ_PROFILE, undefined, {
      deadlineMs: 20_000,
      pollMs: 300,
      ok: (v) => v.followersTotal !== null,
    });
    report.hydrationMs = Date.now() - t0;
    report.header = header;
    if (!header || header.followersTotal === null) {
      // Diagnostic: the layout may have changed in exactly the way the
      // agent's own header reader would hit — capture the page's text so
      // the run can be re-read from the report.
      report.diagnostic = {
        url: page.url(),
        bodyText: await page.evaluate("document.body ? document.body.innerText.slice(0, 800) : ''").catch(() => ""),
      };
      await page.screenshot({ path: `${OUT_DIR}/header-failed.png` }).catch(() => {});
      report.error = "Header follower count never rendered (waited 20s).";
      return finish(report);
    }

    // Trusted click on the followers count (the stock read gesture), with
    // the agent's retry-on-no-dialog and wrong-list-title read-back.
    const clickAndProbe = async (point) => {
      try {
        await page.mouse.click(point.cx, point.cy);
      } catch {
        /* the probe read-back is the confirmation; a throw here just means no dialog */
      }
      return until(page, DIALOG_PROBE, undefined, { deadlineMs: 10_000, pollMs: 300, ok: (v) => v.open });
    };
    let located = await until(page, LOCATE_LIST_LABEL, "followers", { deadlineMs: 20_000, pollMs: 300, ok: (v) => v.found });
    if (!located) {
      report.error = "Followers count label never located (waited 20s).";
      return finish(report);
    }
    let open = await clickAndProbe(located);
    if (!open) {
      await page.keyboard.press("Escape"); // no-op if nothing is open
      located = await until(page, LOCATE_LIST_LABEL, "followers", { deadlineMs: 20_000, pollMs: 300, ok: (v) => v.found });
      if (located) open = await clickAndProbe(located);
    }
    if (open) {
      report.dialogTitle = await page.evaluate(DIALOG_TITLE).catch(() => null);
      const title = report.dialogTitle;
      if (title !== null) {
        const hasF = /followers?/.test(title);
        const hasG = /following/.test(title);
        if (hasG && !hasF) {
          // Wrong list (the click drifted to the neighboring count): close,
          // re-locate, re-click — the agent's own read-back discipline.
          await page.keyboard.press("Escape");
          await sleep(1_000);
          located = await until(page, LOCATE_LIST_LABEL, "followers", { deadlineMs: 20_000, pollMs: 300, ok: (v) => v.found });
          if (located) open = await clickAndProbe(located);
          report.dialogTitle = await page.evaluate(DIALOG_TITLE).catch(() => null);
        }
      }
    }
    if (!open) {
      report.ended = "modal-never-opened";
      report.error = "The followers modal never opened after two trusted clicks (10s probe each).";
      return finish(report);
    }

    // Scroll to the bottom on a human-ish pace until the row count stabilizes
    // (lazy loading finished) or the header total is reached — the same loop
    // as the app's collect.
    const target = header.followersTotal;
    let people = [];
    let prev = -1;
    let stable = 0;
    const listDeadline = Date.now() + 8 * 60_000;
    while (report.scrollIterations < 60 && Date.now() < listDeadline) {
      const s = page.url();
      if (RESTRICTED_URL.test(s)) {
        report.restricted = true;
        report.ended = "restricted";
        report.error = "Challenge appeared mid-list — stop; do not click past it.";
        return finish(report);
      }
      const ex = await page.evaluate(DIALOG_EXTRACT, { self: header.self ?? HANDLE }).catch(() => null);
      if (ex) {
        people = ex.people;
        report.modalCount = ex.count;
      }
      if (ex?.open === false) {
        report.ended = "dialog-closed";
        break; // the modal went away (the user, or the page) — keep what we read
      }
      report.scrollIterations++;
      if (stable >= 3 || (target !== null && people.length >= target && prev === people.length)) {
        report.ended = "done";
        break;
      }
      if (prev !== -1 && people.length === prev) stable++;
      else stable = 0;
      prev = people.length;
      await page.evaluate(DIALOG_SCROLL).catch(() => false);
      await sleep(600 + Math.random() * 900); // the collect's human-ish read pace
    }
    if (report.ended !== "done" && report.ended !== "restricted" && report.ended !== "dialog-closed") {
      report.ended = prev !== -1 ? "bound" : "no-rows";
    }
    report.followers = people.map((p) => p.username);
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(800);
    await page.screenshot({ path: `${OUT_DIR}/final.png` }).catch(() => {});
  } catch (error) {
    report.error = `probe failed: ${String(error?.message ?? error).slice(0, 300)}`;
  } finally {
    await context.close().catch(() => {});
  }
  finish(report);
}

main();
