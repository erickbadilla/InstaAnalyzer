/**
 * Read-only live census (2026-11-25): how Instagram renders DEACTIVATED
 * accounts, and what their profile pages say.
 *
 * Same security contract as probe-hidestory-live.mjs: the user's own visible
 * persistent profile, the page as the user sees it, NO credential reads, NO
 * account-changing clicks. The only permitted click is a read gesture a
 * person would make: the account's OWN followers count (opens the modal).
 * Opening a profile in a NEW TAB is likewise a read gesture (a person does
 * it constantly); every probe tab is closed after its read.
 *
 * Three targets:
 *  1. A DEACTIVATED account's row in the followers modal — does it keep its
 *     custom avatar, or fall back to the default silhouette? Is the row
 *     still a link? Any "deactivated"/"unavailable" text? This decides
 *     whether "no profile image" (the user's proposed prefilter) is usable.
 *  2. The profile page of a deactivated/deleted account — the exact
 *     text, the DOM anchor, and the hydration timing of the "Sorry, this
 *     page isn't available" message.
 *  3. A private-but-ACTIVE profile — it must never read as "unavailable"
 *     (the "account is private" page classifies as active).
 *
 * How deactivated rows are found WITHOUT prior knowledge: scan the followers
 * modal (bounded scroll, the agent's stable-count heuristic) reading each
 * row's avatar element — an <img> with a loaded custom image, an <img> that
 * never loaded, or a non-img avatar. Candidates = rows without a loaded
 * custom image. A bounded sample of candidates + active controls is then
 * verified by opening each profile in a new tab (bounded poll for the
 * verdict, human pace, tab closed after).
 *
 * Output: one JSON object on stdout (self, header count, row census with
 * avatar states, the verified sample with verdicts + hydration timings).
 */
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Bounded poll, never one-shot (live pages are client-rendered shells). */
async function until(page, fn, arg, { deadlineMs = 15_000, pollMs = 300 } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const value = await page.evaluate(fn, arg).catch(() => null);
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

/**
 * Bounded poll of a Node-side probe (a wrapper around page.evaluate). Use
 * this when the done-check must inspect the evaluate RESULT ({found},
 * {open}) — `until` serializes its predicate into the page, and a predicate
 * that references a module-scope const (LOCATE_LIST_LABEL, DIALOG_PROBE)
 * throws a ReferenceError in the browser; the catch swallows it and the
 * wait polls null until the deadline. The check stays here, in Node; only
 * self-contained in-page functions cross the serialization boundary.
 */
async function untilProbe(probe, { deadlineMs = 15_000, pollMs = 300 } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) return null;
    await sleep(pollMs);
  }
}

// --- verbatim from playwright-agent.mjs (the production anchors) --------
const LOCATE_LIST_LABEL = (label) => {
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const word = label.toLowerCase(); // "followers" | "following"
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

/** In-page: scroll the open list modal to its bottom (the agent's DIALOG_SCROLL). */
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
        scroller = el; // keep the deepest scrollable element
      }
    }
    (scroller || dialog).scrollTop = (scroller || dialog).scrollHeight;
    return true;
  }
  window.scrollTo(0, document.body.scrollHeight);
  return false;
};

// --- new for this census --------------------------------------------------

/**
 * In-page: the logged-in user's own username, from the LEFT SIDEBAR's profile
 * avatar (census 2026-11-25: the modern layout has NO <header> element — the
 * sidebar is a plain div; the profile avatar is the sidebar's only
 * single-segment username anchor, an <img> link near the sidebar's bottom,
 * text "Profile").
 */
const SELF_USERNAME = () => {
  const RESERVED = new Set([
    "p", "reel", "reels", "tv", "stories", "story", "explore", "accounts",
    "direct", "web", "channels", "about", "developer", "challenge",
    "checkpoint", "two_factor", "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  let best = null;
  let bestY = -1;
  for (const a of document.querySelectorAll("a[href]")) {
    let u;
    try {
      u = new URL(a.getAttribute("href"), location.href);
    } catch {
      continue;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com") continue;
    const segs = u.pathname.split("/").filter(Boolean);
    if (segs.length !== 1 || RESERVED.has(segs[0]) || !USERNAME.test(segs[0])) continue;
    const r = a.getBoundingClientRect();
    // Left sidebar column, must carry the avatar image.
    if (r.x >= 100 || r.width < 10 || !a.querySelector("img")) continue;
    if (r.y > bestY) {
      bestY = r.y;
      best = segs[0].toLowerCase();
    }
  }
  return best;
};

/** In-page: the feed has hydrated (the shell has ~0 body text). */
const FEED_READY = () => ((document.body?.innerText || "").length > 300 ? "ready" : null);

/**
 * In-page: every rendered row of the open list modal, with its AVATAR state.
 *
 * A modal row is three columns (avatar link / username link / action button);
 * both the avatar and the username anchors share the row's href, so the
 * avatar anchor is the one whose content is an <img> (or a background-image
 * node) rather than a text span. Avatar states:
 *   img  — an <img> is present; `loaded` = whether it actually rendered
 *          (naturalWidth > 0 once complete; null = still loading)
 *   bg   — a background-image node (no <img> to observe loading on)
 *   none — the anchor has neither (a bare link)
 */
const ROW_AVATARS = () => {
  const RESERVED = new Set([
    "p", "reel", "reels", "tv", "stories", "story", "explore", "accounts",
    "direct", "web", "channels", "about", "developer", "challenge",
    "checkpoint", "two_factor", "two-factor",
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
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  const root = dialogs.length ? dialogs[dialogs.length - 1] : document.querySelector("main") || document;
  const rows = [];
  const seen = new Set();
  for (const a of root.querySelectorAll("a[href]")) {
    const username = nameFromHref(a.getAttribute("href"));
    if (!username || seen.has(username)) continue;
    const img = a.querySelector("img");
    const bgNode = a.querySelector("[style*='background-image']");
    const bg = bgNode
      ? (bgNode.getAttribute("style") || "").match(/background-image:\s*url\((['"]?)(.*?)\1\)/)
      : null;
    let avatarKind = "none";
    let src = null;
    let loaded = null;
    if (img) {
      avatarKind = "img";
      src = (img.getAttribute("src") || img.getAttribute("data-src") || "").slice(0, 140);
      loaded = img.complete ? img.naturalWidth > 0 : null;
    } else if (bg) {
      avatarKind = "bg";
      src = bg[2].slice(0, 140);
      loaded = true;
    }
    // The row (the agent's rowOf): first ancestor wide and tall enough.
    let row = a;
    for (let d = 0; d < 10 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 40 && r.height <= 160) break;
    }
    const rowText = (row.innerText || "").replace(/\s+/g, " ").trim().slice(0, 100);
    // Does the row still carry a USERNAME link (a text anchor, not the avatar)?
    const usernameLink = [...row.querySelectorAll("a[href]")]
      .filter((x) => nameFromHref(x.getAttribute("href")) === username)
      .some((x) => !x.querySelector("img") && (x.textContent || "").trim() !== "");
    seen.add(username);
    rows.push({ username, avatarKind, src, loaded, usernameLink, rowText });
  }
  return rows;
};

/**
 * In-page: the verdict for a profile page just navigated to.
 *
 * Challenge FIRST (a challenge must never be read as a verdict). Then the
 * three content states: the "page isn't available" message (deleted /
 * deactivated), the "account is private" message (ACTIVE — must never be
 * conflated with unavailable), and the hydrated profile header (a real,
 * visible profile). Returns null while the shell has not rendered its
 * message yet — the caller keeps polling.
 */
const PROFILE_PAGE_STATE = () => {
  const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
  const title = document.title || "";
  const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;
  const RESTRICTED_TEXT =
    /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;
  if (RESTRICTED_URL.test(location.href) || RESTRICTED_TEXT.test(bodyText)) {
    return { state: "challenge", title, text: bodyText.slice(0, 300) };
  }
  if (/page isn.?t available/i.test(bodyText)) {
    return { state: "unavailable", title, text: bodyText.slice(0, 300) };
  }
  if (/this account is private|account is private/i.test(bodyText)) {
    return { state: "private", title, text: bodyText.slice(0, 300) };
  }
  // A real profile: the header's stat row has hydrated (number + label).
  const stat = [...document.querySelectorAll("main a, main span, main div")]
    .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase())
    .find((t) => /^\d[\d.,]*[km]?\s*(followers|following)$/.test(t));
  if (stat) return { state: "profile", title, text: bodyText.slice(0, 200) };
  if (location.pathname === "/" || location.pathname === "/home") {
    return { state: "redirected_home", title, text: bodyText.slice(0, 200) };
  }
  return null; // shell not hydrated yet
};

// --------------------------------------------------------------------------

try {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());

  try {
    // 1) Login check + self discovery.
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (/^https?:\/\/(www\.)?instagram\.com\/(accounts\/)?login/.test(page.url())) {
      console.log(JSON.stringify({ error: "NOT_LOGGED_IN — the session expired; log in in the window and re-run" }));
      process.exit(0);
    }
    // The feed is a client-rendered shell; wait for content before reading
    // the sidebar (the shell has no anchors beyond the logo).
    await until(page, FEED_READY, undefined, { deadlineMs: 45_000 });
    const self = await until(page, SELF_USERNAME, undefined, { deadlineMs: 15_000 });
    if (!self) {
      console.log(JSON.stringify({ error: "SELF_NOT_FOUND — no profile link in the header; layout may have changed" }));
      process.exit(0);
    }

    // 2) Own profile → followers modal (the one permitted click).
    await page.goto(`https://www.instagram.com/${self}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    // The stats row hydrates a few hundred ms after domcontentloaded.
    // LOCATE_LIST_LABEL answers {found:false} (an object) while the shell is
    // still empty; the found-check happens in Node (untilProbe) — the
    // predicate must be the self-contained in-page function itself, never a
    // wrapper that references module scope (that ReferenceErrors in the
    // page and reads as "not yet" for the whole deadline).
    const locateFollowers = (deadlineMs, pollMs) =>
      untilProbe(
        async () => {
          const r = await page
            .evaluate(LOCATE_LIST_LABEL, "followers")
            .catch(() => ({ found: false }));
          return r.found ? r : null;
        },
        { deadlineMs, pollMs },
      );
    // 45s bound: the diagnostic's 45s/500ms wait is what succeeded today;
    // the agent's production default is 15s (a census probe can afford the
    // slack — it returns the instant the label appears).
    const located = await locateFollowers(45_000, 500);
    if (!located || !located.found) {
      // Diagnose instead of guessing: what does the page actually show?
      const diag = await page
        .evaluate(() => ({
          url: location.href,
          title: document.title,
          bodyLen: (document.body?.innerText || "").length,
          bodyHead: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200),
          mentions: [...document.querySelectorAll("a, span, div, button")]
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => t.length > 0 && t.length <= 40 && /followers?/i.test(t))
            .slice(0, 10),
        }))
        .catch(() => null);
      console.log(JSON.stringify({ error: "FOLLOWERS_COUNT_NOT_FOUND", self, diag }));
      process.exit(0);
    }
    const probeDialog = async (point) => {
      try {
        await page.mouse.click(point.cx, point.cy);
      } catch {
        // Mid-navigation: the probe simply never sees a dialog.
      }
      // DIALOG_PROBE answers {open:false} (an object) while nothing is open;
      // the open-check happens in Node, same serialization rule as above.
      return untilProbe(
        async () => {
          const p = await page.evaluate(DIALOG_PROBE).catch(() => ({ open: false }));
          return p.open ? p : null;
        },
        { deadlineMs: 15_000, pollMs: 500 },
      );
    };
    let dialogOpen = await probeDialog(located);
    if (!dialogOpen) {
      // The agent's own retry (collectListModal): a click that opened
      // nothing is retried ONCE at fresh coordinates — the same gesture a
      // person makes when the list does not open.
      await page.keyboard.press("Escape").catch(() => {});
      const again = await locateFollowers(15_000, 500);
      if (again?.found) dialogOpen = await probeDialog(again);
    }
    const dialogTitle = dialogOpen ? await page.evaluate(DIALOG_TITLE) : null;
    if (!dialogOpen || (dialogTitle && !/followers?/.test(dialogTitle))) {
      console.log(JSON.stringify({ error: "MODAL_DID_NOT_OPEN", self, dialogTitle }));
      process.exit(0);
    }

    // 3) Scan the modal: bounded scroll until the row count stabilizes.
    const rows = new Map();
    let prev = -1;
    let stable = 0;
    for (let i = 0; i < 40; i++) {
      const pass = await page.evaluate(ROW_AVATARS).catch(() => []);
      for (const r of pass) {
        const cur = rows.get(r.username);
        // Keep the strongest avatar observation: a loaded image beats a
        // not-yet-loaded one (lazy loading settles over passes).
        if (!cur || (r.loaded === true && cur.loaded !== true)) rows.set(r.username, r);
        else if (cur) cur.rowText = r.rowText || cur.rowText;
      }
      const count = rows.size;
      if (count === prev) {
        stable += 1;
        if (stable >= 3) break;
      } else {
        stable = 0;
      }
      prev = count;
      await page.evaluate(DIALOG_SCROLL).catch(() => {});
      await sleep(1_200);
    }
    await page.keyboard.press("Escape"); // close the modal (read gesture)

    const all = [...rows.values()];
    const histogram = { imgLoaded: 0, imgUnloaded: 0, bg: 0, none: 0 };
    for (const r of all) {
      if (r.avatarKind === "img" && r.loaded === true) histogram.imgLoaded++;
      else if (r.avatarKind === "img") histogram.imgUnloaded++;
      else if (r.avatarKind === "bg") histogram.bg++;
      else histogram.none++;
    }

    // 4) Pick the verification sample: candidates (no loaded custom image)
    //    + active controls (loaded custom image) to measure both error
    //    directions. Bounded — this is a census, not a sweep.
    const candidates = all.filter((r) => !(r.avatarKind === "img" && r.loaded === true));
    const controls = all.filter((r) => r.avatarKind === "img" && r.loaded === true);
    const sample = [
      ...candidates.slice(0, 8),
      ...controls.slice(0, 3),
      // If the prefilter found nothing, still verify a few active-looking
      // rows: it measures the hidden false-negative rate (deactivated rows
      // that KEEP their custom avatar would be invisible to the prefilter).
      ...(candidates.length === 0 ? controls.slice(0, 5) : []),
    ];

    // 5) Verify each sample profile in a NEW tab (a read gesture a person
    //    makes), bounded poll for the verdict, human pace, tab closed after.
    const verified = [];
    for (const r of sample) {
      await sleep(1_000 + Math.random() * 2_000); // human pace
      const tab = await context.newPage();
      try {
        const t0 = Date.now();
        await tab.goto(`https://www.instagram.com/${r.username}/`, {
          waitUntil: "domcontentloaded",
          timeout: 60_000,
        });
        const verdict = await until(tab, PROFILE_PAGE_STATE, undefined, { deadlineMs: 20_000, pollMs: 300 });
        verified.push({
          username: r.username,
          row: { avatarKind: r.avatarKind, src: r.src, loaded: r.loaded, usernameLink: r.usernameLink, rowText: r.rowText },
          verdict: verdict ? verdict.state : "not_rendered",
          ms: Date.now() - t0,
          url: tab.url(),
          title: verdict?.title ?? null,
          text: verdict?.text ?? (tab.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300)).catch(() => null)),
        });
        // Screenshot the surprises: a candidate that turns out to be a real
        // profile (prefilter false positive) or a control that reads
        // unavailable (prefilter false negative) is exactly what the census
        // exists to document.
        if (
          (r.avatarKind !== "img" || r.loaded !== true) && verdict?.state === "profile" ||
          (r.avatarKind === "img" && r.loaded === true) && verdict?.state === "unavailable"
        ) {
          await tab
            .screenshot({ path: `probe-inactive-${r.username}.png` })
            .catch(() => {});
        }
      } finally {
        await tab.close().catch(() => {});
      }
    }

    console.log(
      JSON.stringify(
        {
          self,
          headerCount: located.text,
          dialogTitle,
          rowsScanned: all.length,
          avatarHistogram: histogram,
          sampleRows: all.slice(0, 15),
          candidateCount: candidates.length,
          verified,
        },
        null,
        1,
      ),
    );
  } finally {
    await context.close();
  }
} catch (err) {
  console.log(
    JSON.stringify({
      error: err && /singleton|lock|profile/i.test(String(err.message ?? err)) ? "PROFILE_LOCKED — another Chromium holds the browser profile (close the app) and re-run" : String(err),
    }),
  );
}
