/**
 * Read-only live census of the modern Instagram search flow (2026-11-20):
 * the feed has a magnifying-glass ICON button (no text box); clicking it
 * opens a search PANEL that holds the real input; typing shows a results
 * dropdown; clicking a result routes to the profile.
 *
 * Security contract (same as the other probes): the user's own visible
 * persistent profile. Clicks are ONLY (a) the search icon (a read gesture a
 * person makes) and (b) the user's OWN search result (routes to the user's
 * OWN profile — no follow/unfollow toggle to misclick). It can never
 * unfollow anyone or change the account. No credential reads; a login or
 * challenge page stops the probe.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

const READ_SELF = () => {
  const RESERVED = new Set(["p","reel","reels","tv","stories","story","explore","accounts","direct","web","channels","about","developer","challenge","checkpoint","two_factor","two-factor"]);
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

// The search icon's clickable ancestor (a read gesture target). Returns its
// center so the trusted mouse can click it.
const SEARCH_ICON = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  // The icon is svg[aria-label="Search"]; the clickable unit is an ancestor.
  let icon = null;
  for (const s of document.querySelectorAll("svg")) {
    if ((s.getAttribute("aria-label") || "").toLowerCase() === "search" && isVisible(s)) { icon = s; break; }
  }
  if (!icon) return { found: false };
  let node = icon;
  let unit = null;
  for (let d = 0; d < 8 && node; d++) {
    const role = node.getAttribute && node.getAttribute("role");
    const isBtn = (node.tagName === "BUTTON" || node.tagName === "A" || role === "button" ||
      (node.getAttribute && /pointer/.test(getComputedStyle(node).cursor)));
    if (isBtn) { unit = node; break; }
    node = node.parentElement;
  }
  const target = unit || icon;
  const r = target.getBoundingClientRect();
  return {
    found: true,
    unitTag: target.tagName,
    unitRole: target.getAttribute && target.getAttribute("role"),
    unitHref: target.getAttribute && target.getAttribute("href"),
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2),
  };
};

// After opening the panel: find the real text input + any contenteditable.
const PANEL_INPUTS = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const inputs = [...document.querySelectorAll("input")].map((i) => ({
    tag: "input", type: i.type, placeholder: i.placeholder || null,
    ariaLabel: i.getAttribute("aria-label"), role: i.getAttribute("role"),
    rect: box(i), visible: isVisible(i),
  }));
  const editables = [...document.querySelectorAll("[contenteditable=''],[contenteditable='true']")].map((e) => ({
    tag: e.tagName, role: e.getAttribute("role"), ariaLabel: e.getAttribute("aria-label"),
    rect: box(e), visible: isVisible(e),
  }));
  const dialogs = [...document.querySelectorAll("[role='dialog'],[role='listbox'],[aria-modal='true']")]
    .filter(isVisible)
    .map((d) => ({ role: d.getAttribute("role"), aria: d.getAttribute("aria-label"), rect: box(d) }));
  return { inputs, editables, dialogs };
};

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
    const bold = [...row.querySelectorAll("span")].map((s) => (s.textContent || "").trim()).filter((t) => t !== "").slice(0, 4);
    rows.push({ href: a.getAttribute("href"), linkText: (a.textContent || "").trim().slice(0, 60), bold, role: row.getAttribute("role"), aria: row.getAttribute("aria-label"), rect: { x: Math.round(rr.x), y: Math.round(rr.y), w: Math.round(rr.width), h: Math.round(rr.height) } });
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

const SET_FLAG = () => { window.__igpm_probe = true; return true; };
const READ_FLAG = () => window.__igpm_probe === true;
const CLEAR_INPUT = (sel) => {
  const els = [...document.querySelectorAll("input")];
  const inp = els.find((i) => /search/i.test(i.placeholder || "") || (i.getAttribute("aria-label") || "").toLowerCase() === "search");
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
      if (Date.now() > deadline) return v;
      await sleep(pollMs);
    }
  };

  try {
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const url = page.url();
    if (/challenges|checkpoint|two[_-]?factor|suspended/i.test(url) || /(accounts\/)?login(\.|\/|\?|$)/i.test(url)) {
      say("STOP", { url, reason: /challenges|checkpoint|two[_-]?factor|suspended/i.test(url) ? "challenge" : "not_logged_in" });
      await sleep(2000);
      return;
    }

    const self = await until(READ_SELF, (v) => v !== null && v !== undefined);
    say("SELF", self);
    if (!self) { say("STOP", { reason: "no self" }); return; }

    // (1) Click the search icon (read gesture) → the panel opens.
    const icon = await until(SEARCH_ICON, (v) => v && v.found, { deadlineMs: 12_000 });
    say("ICON", icon);
    if (!icon || !icon.found) { say("STOP", { reason: "no search icon" }); return; }
    await page.mouse.click(icon.cx, icon.cy);

    // (2) Bounded wait for the panel's real input to appear.
    const panel = await until(
      PANEL_INPUTS,
      (v) => v && (v.inputs.some((i) => i.visible) || v.editables.some((e) => e.visible) || v.dialogs.length > 0),
      { deadlineMs: 10_000, pollMs: 300 },
    );
    say("PANEL", panel);
    if (panel) await page.screenshot({ path: "job-tmp/search-panel.png" }).catch(() => {});

    // (3) Focus + type the user's own username into the panel input.
    const input = (panel?.inputs || []).filter((i) => i.visible).slice().sort((a, b) => b.rect.w - a.rect.w)[0];
    if (!input) { say("STOP", { reason: "panel has no visible input" }); return; }
    await page.mouse.click(Math.round(input.rect.x + input.rect.w / 2), Math.round(input.rect.y + input.rect.h / 2));
    await sleep(250);
    await page.keyboard.type(self, { delay: 60 });
    const t0 = Date.now();

    // (4) Bounded wait for the results dropdown.
    const results = await until(SEARCH_RESULTS, (v) => v && v.length > 0, { deadlineMs: 12_000, pollMs: 300 });
    say("RESULTS", { searched: self, msToRender: Date.now() - t0, count: results ? results.length : 0, rows: results });
    if (results && results.length) await page.screenshot({ path: "job-tmp/search-results.png" }).catch(() => {});

    const exact = (results || []).find((r) => {
      try { const u = new URL(r.href, page.url()); return u.pathname.replace(/\/+$/g, "") === `/${self}`; } catch { return false; }
    });
    say("EXACT_MATCH", exact);

    if (exact) {
      say("EXACT_HREF", exact.href);
      await page.evaluate(SET_FLAG);
      const cx = Math.round(exact.rect.x + exact.rect.w / 2);
      const cy = Math.round(exact.rect.y + exact.rect.h / 2);
      const navT0 = Date.now();
      await page.mouse.click(cx, cy);
      const path = await until(() => location.pathname.replace(/\/+$/g, ""), (v) => v === `/${self}`, { deadlineMs: 15_000, pollMs: 250 });
      const spa = await page.evaluate(READ_FLAG).catch(() => false);
      say("NAV", { msToLand: Date.now() - navT0, finalPath: path, spaFlagSurvived: spa, kind: spa ? "client_side_spa" : "full_reload_or_unchanged" });
      say("OWN_PROFILE_URL", page.url());
      // Is the search panel still present after navigating (reset behavior)?
      const afterPanel = await until(PANEL_INPUTS, () => true, { deadlineMs: 1000, pollMs: 500 });
      say("PANEL_AFTER_NAV", afterPanel);
      await page.keyboard.press("Escape").catch(() => {});
      await page.evaluate(CLEAR_INPUT).catch(() => {});
    } else {
      say("NAV", { skipped: "no exact match; not clicking" });
      await page.keyboard.press("Escape").catch(() => {});
    }

    console.log("done (read-only; clicks were the search icon + the user's own profile)");
  } catch (error) {
    say("ERROR", String(error));
  } finally {
    await context.close().catch(() => {});
  }
}

await main();
