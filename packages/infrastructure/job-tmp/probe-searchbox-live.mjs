/**
 * Read-only live census of Instagram's GLOBAL search box + results dropdown
 * (2026-11-20). Purpose: capture the real DOM so the agent's search-based
 * unfollow navigation (type a username, client-side route to the profile) is
 * written against a live census, never imagination.
 *
 * Security contract (spec §10/§16 — same as probe-hidestory-live.mjs):
 *  - The user's own visible persistent profile; the page as the user sees it.
 *  - NO account-changing click. The ONLY click this probe performs is on the
 *    user's OWN search result, which routes to the user's OWN profile — the one
 *    profile with no follow/unfollow toggle to misclick. It can never
 *    unfollow anyone or change the account.
 *  - Typing into the search box and clearing it are read gestures a person
 *    makes; they are undone at the end.
 *  - NO password / cookie / storage reads. A login or challenge page stops the
 *    probe (recorded, not clicked past).
 *
 * What it records:
 *  1. Every search-like <input> on the home page (placeholder, aria-label,
 *     role, inside-<header>, rect) — to pick a stable production anchor.
 *  2. The results dropdown (each result row: href, username text, display
 *     name, "type" badge, role, rect).
 *  3. Hydration timing: keystroke → first result row rendered.
 *  4. Whether clicking a result is a client-side (SPA, same document) or a
 *     full document reload — via a window flag that survives SPA nav but is
 *     wiped by a reload. This is the whole speed question.
 *  5. How the box resets between searches (set value + input event).
 *
 * Run from packages/infrastructure (resolves Playwright 1.65.0, the agent's).
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

// --- verbatim from playwright-agent.mjs (the logged-in identity) ----------
const READ_SELF = () => {
  const RESERVED = new Set([
    "p","reel","reels","tv","stories","story","explore","accounts","direct","web","channels",
    "about","developer","challenge","checkpoint","two_factor","two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try { u = new URL(raw, location.href); } catch { return null; }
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
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    const name = nameFromHref(a.getAttribute("href"));
    if (name) return name;
  }
  return null;
};

// Survey every search-like input; we choose the global one from this data.
const SEARCH_INPUTS = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  return [...document.querySelectorAll("input")]
    .filter((i) => isVisible(i) && (i.type === "search" || /search/i.test(i.placeholder || "")))
    .map((i) => {
      const r = i.getBoundingClientRect();
      return {
        type: i.type,
        placeholder: i.placeholder || null,
        ariaLabel: i.getAttribute("aria-label"),
        role: i.getAttribute("role"),
        inHeader: !!i.closest("header"),
        closestRole: (() => {
          let n = i.parentElement;
          for (let d = 0; d < 6 && n; d++) {
            if (n.getAttribute && n.getAttribute("role")) return n.getAttribute("role");
            n = n.parentElement;
          }
          return null;
        })(),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
};

// The results dropdown that appears while typing. Rows are anchors to a single
// username segment; we climb to the row band and de-dup by position.
const SEARCH_RESULTS = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const RESERVED = new Set(["p","reel","reels","tv","stories","story","explore","accounts","direct","web","channels","about","developer","challenge","checkpoint","two_factor","two-factor"]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const pageHost = (location.hostname || "").toLowerCase();
  const rows = [];
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    let segs = [];
    try {
      const u = new URL(a.getAttribute("href"), location.href);
      const h = (u.hostname || "").toLowerCase();
      if (h === "" || h === pageHost || h === "www.instagram.com" || h === "instagram.com")
        segs = u.pathname.split("/").filter(Boolean);
    } catch { continue; }
    if (segs.length !== 1 || RESERVED.has(segs[0]) || !USERNAME.test(segs[0])) continue;
    let row = a;
    for (let d = 0; d < 8 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 30 && r.height <= 120) break;
    }
    const rr = row.getBoundingClientRect();
    const boldSpans = [...row.querySelectorAll("span")].map((s) => (s.textContent || "").trim()).filter((t) => t !== "");
    rows.push({
      href: a.getAttribute("href"),
      linkText: (a.textContent || "").trim().slice(0, 60),
      bold: boldSpans.slice(0, 4),
      role: row.getAttribute("role"),
      aria: row.getAttribute("aria-label"),
      rect: { x: Math.round(rr.x), y: Math.round(rr.y), w: Math.round(rr.width), h: Math.round(rr.height) },
    });
  }
  const seen = new Set();
  const uniq = [];
  for (const r of rows) {
    const key = `${r.rect.x},${r.rect.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(r);
  }
  return uniq;
};

// --- SPA-vs-reload detector ------------------------------------------------
const SET_FLAG = () => { window.__igpm_probe = true; return true; };
const READ_FLAG = () => window.__igpm_probe === true;

const CLEAR_SEARCH = () => {
  const inp = [...document.querySelectorAll("input")].find(
    (i) => (i.type === "search" || /search/i.test(i.placeholder || "")) && !i.closest("header"),
  );
  if (!inp) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, "");
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
};

async function main() {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());

  const until = async (fn, ok, { deadlineMs = 15_000, pollMs = 300 } = {}) => {
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      const v = await page.evaluate(fn).catch(() => null);
      if (ok(v)) return v;
      if (Date.now() > deadline) return v; // last value (maybe null) — caller decides
      await sleep(pollMs);
    }
  };

  try {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const url = page.url();
    const challenged = /challenges|checkpoint|two[_-]?factor|suspended/i.test(url);
    const login = /(accounts\/)?login(\.|\/|\?|$)/i.test(url);
    if (challenged || login) {
      say("STOP", { url, reason: challenged ? "challenge" : "not_logged_in" });
      await sleep(2000); // let the user see the window before it closes
      return;
    }

    const self = await until(READ_SELF, (v) => v !== null && v !== undefined);
    say("SELF", self);
    if (!self) { say("STOP", { reason: "could not read own username" }); return; }

    const inputs = await until(SEARCH_INPUTS, (v) => v && v.length > 0);
    say("SEARCH_INPUTS", inputs);
    if (!inputs || inputs.length === 0) { say("STOP", { reason: "no search input found" }); return; }

    // Choose the global search box: prefer a non-header one; if several, the widest.
    const candidates = inputs.filter((i) => !i.inHeader);
    const box = (candidates.length ? candidates : inputs).slice().sort((a, b) => b.rect.w - a.rect.w)[0];

    await page.mouse.click(Math.round(box.rect.x + box.rect.w / 2), Math.round(box.rect.y + box.rect.h / 2));
    await sleep(300);
    await page.keyboard.type(self, { delay: 60 });
    const t0 = Date.now();

    const results = await until(SEARCH_RESULTS, (v) => v && v.length > 0, { deadlineMs: 12_000, pollMs: 300 });
    say("RESULTS", { searched: self, msToRender: Date.now() - t0, count: results ? results.length : 0, rows: results });
    if (results && results.length) {
      await page.screenshot({ path: "job-tmp/searchbox-dropdown.png" }).catch(() => {});
    }

    const exact = (results || []).find((r) => {
      try {
        const u = new URL(r.href, page.url());
        return u.pathname.replace(/\/+$/g, "") === `/${self}`;
      } catch { return false; }
    });
    say("EXACT_MATCH", exact);

    if (exact) {
      say("EXACT_HREF", exact.href);
      // One safe click: the user's OWN profile (no toggle to misclick). The
      // flag distinguishes a client-side (SPA) nav from a full reload.
      await page.evaluate(SET_FLAG);
      const cx = Math.round(exact.rect.x + exact.rect.w / 2);
      const cy = Math.round(exact.rect.y + exact.rect.h / 2);
      const navT0 = Date.now();
      await page.mouse.click(cx, cy);
      const path = await until(
        () => location.pathname.replace(/\/+$/g, ""),
        (v) => v === `/${self}`,
        { deadlineMs: 15_000, pollMs: 250 },
      );
      const spa = await page.evaluate(READ_FLAG).catch(() => false);
      say("NAV", {
        msToLand: Date.now() - navT0,
        finalPath: path,
        spaFlagSurvived: spa,
        kind: spa ? "client_side_spa" : "full_reload_or_unchanged",
      });
      say("OWN_PROFILE_URL", page.url());

      // Reset the search box so the window is left clean.
      await page.keyboard.press("Escape").catch(() => {});
      await page.evaluate(CLEAR_SEARCH).catch(() => {});
    } else {
      say("NAV", { skipped: "no exact match in dropdown; not clicking anything" });
      await page.keyboard.press("Escape").catch(() => {});
    }

    console.log("done (read-only; the only click was the user's own profile)");
  } catch (error) {
    say("ERROR", String(error));
  } finally {
    await context.close().catch(() => {});
  }
}

await main();
