/**
 * Refined read-only census of the modern Instagram search flow (2026-11-20).
 * Fixes the earlier probe's two bugs:
 *   1. The panel shows *suggestions* (people you follow) the instant it opens;
 *      results only filter once the query resolves. -> wait for a dropdown
 *      row whose href EXACTLY matches the query, not "any rows present".
 *   2. Result rows must be restricted to the DROPDOWN region (x>=300, y>=100)
 *      so the left-sidebar profile link (x=0, full-height) is never mistaken
 *      for a result and clicked.
 *
 * Security contract (unchanged): the user's own visible persistent profile.
 * The only clicks are (a) the search icon (read gesture) and (b) the user's
 * OWN profile row in the dropdown (no follow/unfollow toggle to misclick).
 * A nonsense query is used to capture the "no exact match" state — it matches
 * nobody and is never clicked. Nothing can change the account.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

const RESERVED = ["p","reel","reels","tv","stories","story","explore","accounts","direct","web","channels","about","developer","challenge","checkpoint","two_factor","two-factor"];
const USERNAME_RE = "^[a-zA-Z0-9._]{1,30}$";

const READ_SELF = (ctx) => {
  const RESERVED = new Set(ctx.reserved);
  const USERNAME = new RegExp(ctx.userRe);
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
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com") return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1 || RESERVED.has(segments[0]) || !USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    const name = nameFromHref(a.getAttribute("href"));
    if (name) return name;
  }
  return null;
};

// Search results RESTRICTED to the dropdown region (below the top search bar,
// to the right of the sidebar). This is the set the agent may act on. The
// reserved-word list, username shape, and the query arrive via the runtime
// arg (`ctx`) so the function source stays self-contained for Playwright's
// stringified evaluate.
const makeResults = (ctx) => {
  const RESERVED = new Set(ctx.reserved);
  const USERNAME = new RegExp(ctx.userRe);
  const queryLower = ctx.q;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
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
    const rr = a.getBoundingClientRect();
    // DROPDOWN region only: right of the sidebar (x>=300) and below the top
    // bar (y>=90). Excludes the left nav profile link and the top search bar.
    if (rr.x < 300 || rr.y < 90) continue;
    let row = a;
    for (let d = 0; d < 8 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 30 && r.height <= 120) break;
    }
    const r = row.getBoundingClientRect();
    rows.push({
      href: a.getAttribute("href"),
      user: segs[0].toLowerCase(),
      exact: queryLower ? segs[0].toLowerCase() === queryLower : null,
      linkText: (a.textContent || "").trim().slice(0, 60),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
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

const INPUT_INFO = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  return [...document.querySelectorAll("input")].map((i) => ({
    type: i.type, placeholder: i.placeholder || null, ariaLabel: i.getAttribute("aria-label"),
    rect: box(i), visible: isVisible(i),
  }));
};

const ICON = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  let icon = null;
  for (const s of document.querySelectorAll("svg")) {
    if ((s.getAttribute("aria-label") || "").toLowerCase() === "search" && isVisible(s)) { icon = s; break; }
  }
  if (!icon) return { found: false };
  let node = icon, unit = null;
  for (let d = 0; d < 8 && node; d++) {
    const role = node.getAttribute && node.getAttribute("role");
    if (node.tagName === "BUTTON" || node.tagName === "A" || role === "button" || /pointer/.test(getComputedStyle(node).cursor)) { unit = node; break; }
    node = node.parentElement;
  }
  const t = unit || icon;
  const r = t.getBoundingClientRect();
  return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
};

const SET_FLAG = () => { window.__igpm_probe = true; return true; };
const READ_FLAG = () => window.__igpm_probe === true;

async function main() {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, { headless: false, viewport: { width: 1280, height: 900 } });
  const page = (context.pages()[0] ?? null) || (await context.newPage());
  const until = async (fn, arg, ok, { deadlineMs = 15_000, pollMs = 300 } = {}) => {
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      const v = await page.evaluate(fn, arg).catch(() => null);
      if (ok(v)) return v;
      if (Date.now() > deadline) return v;
      await sleep(pollMs);
    }
  };
  // Focus the top search input, clear it, and type a query.
  const typeInSearch = async (text) => {
    const inputs = (await page.evaluate(INPUT_INFO).catch(() => [])) || [];
    const inp = inputs.filter((i) => i.visible && (i.placeholder === "Search" || i.ariaLabel === "Search input"))
      .slice().sort((a, b) => b.rect.w - a.rect.w)[0];
    if (!inp) return { ok: false, reason: "no search input" };
    await page.mouse.click(Math.round(inp.rect.x + inp.rect.w / 2), Math.round(inp.rect.y + inp.rect.h / 2));
    await sleep(200);
    // Select-all + delete to clear whatever is there (suggestions / old query).
    await page.keyboard.down("Meta"); await page.keyboard.press("a"); await page.keyboard.up("Meta");
    await page.keyboard.press("Backspace");
    await sleep(150);
    await page.keyboard.type(text, { delay: 55 });
    return { ok: true };
  };

  try {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const url = page.url();
    if (/challenges|checkpoint|two[_-]?factor|suspended/i.test(url) || /(accounts\/)?login(\.|\/|\?|$)/i.test(url)) {
      say("STOP", { url, reason: /challenges|checkpoint|two[_-]?factor|suspended/i.test(url) ? "challenge" : "not_logged_in" });
      await sleep(2000);
      return;
    }
    const self = await until(READ_SELF, { reserved: RESERVED, userRe: USERNAME_RE }, (v) => v !== null && v !== undefined);
    say("SELF", self);
    if (!self) { say("STOP", { reason: "no self" }); return; }

    // Open the search panel (read gesture).
    const icon = await until(ICON, undefined, (v) => v && v.found, { deadlineMs: 12_000 });
    say("ICON", icon);
    if (!icon || !icon.found) { say("STOP", { reason: "no search icon" }); return; }
    await page.mouse.click(icon.cx, icon.cy);
    await until(INPUT_INFO, undefined, (v) => v && v.some((i) => i.visible && i.placeholder === "Search"), { deadlineMs: 8_000 });

    // --- Search 1: the user's OWN username (safe to click) -----------------
    await typeInSearch(self);
    const t0 = Date.now();
    // Wait for a DROPDOWN row whose href EXACTLY matches self (the real
    // filtered result, not the stale suggestions).
    const r1 = await until(makeResults, { q: self.toLowerCase(), reserved: RESERVED, userRe: USERNAME_RE }, (v) => v && v.some((r) => r.exact), { deadlineMs: 12_000, pollMs: 300 });
    const exactRow = (r1 || []).find((r) => r.exact);
    say("RESULTS1", { searched: self, msToExact: exactRow ? Date.now() - t0 : null, count: (r1 || []).length, first: (r1 || []).slice(0, 3), exactRow });
    await page.screenshot({ path: "job-tmp/search-own.png" }).catch(() => {});

    if (exactRow) {
      await page.evaluate(SET_FLAG);
      const cx = Math.round(exactRow.rect.x + exactRow.rect.w / 2);
      const cy = Math.round(exactRow.rect.y + exactRow.rect.h / 2);
      const navT0 = Date.now();
      await page.mouse.click(cx, cy);
      const path = await until(() => location.pathname.replace(/\/+$/g, ""), undefined, (v) => v === `/${self}`, { deadlineMs: 15_000, pollMs: 250 });
      const spa = await page.evaluate(READ_FLAG).catch(() => false);
      say("NAV1", { msToLand: Date.now() - navT0, finalPath: path, spa: spa ? "client_side_spa" : "full_reload_or_unchanged" });

      // After landing on the profile: is the top search box still present?
      // (If yes, the next item just re-focuses + types — no re-open needed.)
      const inputsAfter = await page.evaluate(INPUT_INFO).catch(() => []);
      say("INPUTS_AFTER_NAV", inputsAfter);
    }

    // --- Search 2: a nonsense query -> the "no exact match" state ----------
    // (This matches nobody; it is NEVER clicked. It shows what the agent
    // sees when a username has no profile, so it can trigger the fallback.)
    // Navigate back to a page that has the search icon, then search nonsense.
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
    const icon2 = await until(ICON, undefined, (v) => v && v.found, { deadlineMs: 12_000 });
    if (icon2 && icon2.found) {
      await page.mouse.click(icon2.cx, icon2.cy);
      await until(INPUT_INFO, undefined, (v) => v && v.some((i) => i.visible && i.placeholder === "Search"), { deadlineMs: 8_000 });
      const nonsense = "zzqx_no_such_handle_9482";
      await typeInSearch(nonsense);
      const t1 = Date.now();
      const r2 = await until(makeResults, { q: nonsense.toLowerCase(), reserved: RESERVED, userRe: USERNAME_RE }, () => true, { deadlineMs: 6_000, pollMs: 400 });
      say("RESULTS_NOMATCH", {
        searched: nonsense, ms: Date.now() - t1, count: (r2 || []).length,
        hasExact: !!(r2 || []).some((r) => r.exact),
        first: (r2 || []).slice(0, 3),
      });
      await page.screenshot({ path: "job-tmp/search-nomatch.png" }).catch(() => {});
    }

    // Reset + clean up.
    await page.keyboard.press("Escape").catch(() => {});
    console.log("done (read-only; clicks: search icon + user's own profile only)");
  } catch (error) {
    say("ERROR", String(error));
  } finally {
    await context.close().catch(() => {});
  }
}

await main();
