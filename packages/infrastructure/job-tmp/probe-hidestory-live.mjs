/**
 * Read-only live diagnostic for the hide-story failure (2026-11-20).
 *
 * Same security contract as probe-hidestory.mjs: the user's own visible
 * persistent profile, the page as the user sees it, NO clicks, NO form
 * changes, NO credential reads. Bounded scrolling is a read gesture (it
 * only reveals lazily loaded rows) and is undone at the end.
 *
 * It runs the EXACT production probe functions (copied verbatim from
 * playwright-agent.mjs) against the live DOM and dumps what they see:
 * - HIDE_STORY_READY (row count + search box)
 * - HIDE_STORY_ROW for each member of the user's failing list, plus
 *   a raw mask-chain dump for sample rows (hidden + visible) so the
 *   state vocabulary of the live, post-interaction page is visible.
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

// The members of the lists whose Apply runs misbehaved (from the app DB).
const TARGETS = ["_dime_victor", "allannande", "anniev_07"];

const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  headless: false,
  viewport: { width: 1280, height: 900 },
});
const page = (context.pages()[0] ?? null) || (await context.newPage());

// --- verbatim from playwright-agent.mjs ---------------------------------
const HIDE_STORY_READY = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const inputs = [...document.querySelectorAll("input")].filter(
    (i) =>
      isVisible(i) &&
      (i.type === "search" || /search/i.test(i.placeholder || "")) &&
      !i.closest("header"),
  );
  const box = inputs.length ? inputs[inputs.length - 1] : null;
  const search = box
    ? (() => {
        const r = box.getBoundingClientRect();
        return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
      })()
    : { found: false, cx: null, cy: null };
  const rows = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible)
    .length;
  return { search, rows };
};

const HIDE_STORY_ROW = (target) => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = normalize(target).replace(/^@/, "");
  const none = { found: false, state: null, rows: 0, cx: null, cy: null };
  if (!wanted) return none;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  const stateOf = (toggle) => {
    const masks = [];
    const visit = (node, depth) => {
      if (!node || depth > 3) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      if (mask && mask !== "none") masks.push(mask);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const joined = masks.join(",");
    if (/circle-check/.test(joined)) return "hidden";
    if (/circle__outline/.test(joined)) return "visible";
    return null;
  };
  const rowOf = (toggle) => {
    let row = toggle;
    for (let i = 0; i < 6 && row.parentElement; i++) {
      row = row.parentElement;
      const style = row.getAttribute("style") || "";
      if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return row;
    }
    let fallback = toggle;
    for (let i = 0; i < 3 && fallback.parentElement; i++) fallback = fallback.parentElement;
    const r = fallback.getBoundingClientRect();
    return r.width >= 250 ? fallback : null;
  };
  for (const toggle of toggles) {
    const row = rowOf(toggle);
    if (!row) continue;
    const matches = [...row.querySelectorAll("span")]
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .some((s) => normalize(s.textContent) === wanted);
    if (!matches) continue;
    row.scrollIntoView({ block: "center" });
    const r = row.getBoundingClientRect();
    return {
      found: true,
      state: stateOf(toggle),
      rows: toggles.length,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
    };
  }
  return { found: false, state: null, rows: toggles.length, cx: null, cy: null };
};
// --------------------------------------------------------------------------

/** Diagnostic dump for one row: everything the production code reads, raw. */
const ROW_DIAG = (username) => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = normalize(username).replace(/^@/, "");
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  for (const toggle of toggles) {
    const row = (() => {
      let el = toggle;
      for (let i = 0; i < 6 && el.parentElement; i++) {
        el = el.parentElement;
        const style = el.getAttribute("style") || "";
        if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return el;
      }
      return null;
    })();
    if (!row) continue;
    const spans = [...row.querySelectorAll("span")].map((s) => ({
      text: (s.textContent || "").trim().slice(0, 60),
      weight: getComputedStyle(s).fontWeight,
    }));
    if (!spans.some((s) => normalize(s.text) === wanted)) continue;
    // Raw mask chain: the toggle itself and up to 4 levels of descendants.
    const chain = [];
    const visit = (node, depth) => {
      if (!node || depth > 4) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      chain.push({
        depth,
        tag: node.tagName,
        role: node.getAttribute("role"),
        aria: node.getAttribute("aria-label"),
        mask: mask.slice(0, 160),
        bg: s.backgroundColor,
      });
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const r = row.getBoundingClientRect();
    return {
      username: wanted,
      rowStyle: (row.getAttribute("style") || "").slice(0, 200),
      rowRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      spans: spans.slice(0, 6),
      maskChain: chain.slice(0, 12),
    };
  }
  return null;
};

try {
  await page.goto("https://www.instagram.com/accounts/hide_story_and_live_from/", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  if (/^https?:\/\/(www\.)?instagram\.com\/(accounts\/)?login/.test(page.url())) {
    console.log(JSON.stringify({ error: "NOT_LOGGED_IN — the session expired" }));
    process.exit(0);
  }
  // Bounded hydration wait (the shell race): rows appear ~3.5s later.
  const readyPoll = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    let ready = null;
    for (;;) {
      ready = await page.evaluate(HIDE_STORY_READY).catch(() => null);
      if (ready && ready.rows > 0) break;
      if (Date.now() >= deadline) break;
      await page.waitForTimeout(300);
    }
    return ready;
  };
  const ready = await readyPoll(15_000);
  console.log("READY:", JSON.stringify(ready));

  // Bounded scroll-scan (read gesture) until every target is found or the
  // list stops growing — mirrors the agent's own scan.
  const found = new Map();
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 40; i++) {
    for (const t of TARGETS) {
      if (found.has(t)) continue;
      const r = await page.evaluate(HIDE_STORY_ROW, t).catch(() => null);
      if (r && r.found) found.set(t, r);
    }
    if ([...TARGETS].every((t) => found.has(t))) break;
    const rowsNow = ready ? ready.rows : -1;
    const fresh = await page.evaluate(HIDE_STORY_READY).catch(() => null);
    const count = fresh ? fresh.rows : rowsNow;
    if (count === prev) {
      stable += 1;
      if (stable >= 3) break;
    } else {
      stable = 0;
    }
    prev = count;
    await page
      .evaluate(() => {
        const els = [...document.querySelectorAll("div,main,section")].filter((el) => {
          const s = getComputedStyle(el);
          return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
        });
        if (!els.length) return false;
        els.reduce((a, b) => (b.scrollHeight > a.scrollHeight ? b : a)).scrollTo({ top: 1e9 });
        return true;
      })
      .catch(() => {});
    await page.waitForTimeout(1_200);
  }

  console.log("FOUND:", JSON.stringify([...found.entries()].map(([t, r]) => ({ target: t, ...r }))));
  for (const t of TARGETS) if (!found.has(t)) console.log(`MISSING: ${t}`);

  // Raw structure dumps: every found target + two sample rows (the first
  // visible toggle rows in the current viewport, whatever their state).
  const diags = [];
  for (const t of TARGETS) {
    const d = await page.evaluate(ROW_DIAG, t).catch(() => null);
    if (d) diags.push(d);
  }
  const samples = await page
    .evaluate(() => {
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden";
      };
      const pick = [];
      const seen = new Set();
      for (const b of document.querySelectorAll("[role='button']")) {
        if ((b.getAttribute("aria-label") || "").toLowerCase() !== "toggle checkbox") continue;
        if (!isVisible(b)) continue;
        let row = b;
        for (let i = 0; i < 6 && row.parentElement; i++) {
          row = row.parentElement;
          const style = row.getAttribute("style") || "";
          if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) break;
        }
        const spans = [...row.querySelectorAll("span")].map((s) => (s.textContent || "").trim());
        const name = spans.find((s) => s.length > 0);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (pick.length >= 4) break;
        pick.push(name);
      }
      return pick;
    })
    .catch(() => []);
  for (const s of samples) {
    const d = await page.evaluate(ROW_DIAG, s).catch(() => null);
    if (d && !diags.some((x) => x.username === d.username)) diags.push(d);
  }
  console.log("DIAG:", JSON.stringify(diags, null, 1));

  // Undone scroll: back to the top (the page as the user left it).
  await page
    .evaluate(() => {
      const els = [...document.querySelectorAll("div,main,section")].filter((el) => {
        const s = getComputedStyle(el);
        return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollTop > 0;
      });
      for (const el of els) el.scrollTo({ top: 0 });
    })
    .catch(() => {});
  console.log("done (read-only; no clicks, no form changes)");
} finally {
  await context.close();
}
