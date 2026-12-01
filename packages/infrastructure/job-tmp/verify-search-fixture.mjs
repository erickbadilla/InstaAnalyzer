/**
 * Hermetic verification of the new search-navigation selectors (2026-11-20).
 * Serves the SAME fixture shape the browser-session tests use on a loopback
 * server, drives a real headless Chromium through the agent's exact in-page
 * functions (copied verbatim from playwright-agent.mjs), and proves the
 * search path executes: icon → input → type → exact row (over a lookalike)
 * → click → landed-handle read-back. Nothing leaves the machine; no account
 * is touched.
 */
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

// --- verbatim from playwright-agent.mjs --------------------------------
const SEARCH_INPUT = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const boxes = [...document.querySelectorAll("input")].filter(
    (i) =>
      isVisible(i) &&
      (i.type === "search" ||
        (i.placeholder || "").toLowerCase() === "search" ||
        (i.getAttribute("aria-label") || "").toLowerCase() === "search input"),
  );
  if (boxes.length === 0) return { found: false, cx: null, cy: null };
  const box = boxes.slice().sort((a, b) => {
    const dy = a.getBoundingClientRect().y - b.getBoundingClientRect().y;
    if (Math.abs(dy) > 20) return dy;
    return b.getBoundingClientRect().width - a.getBoundingClientRect().width;
  })[0];
  const r = box.getBoundingClientRect();
  return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
};

const SEARCH_ICON = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  let icon = null;
  for (const s of document.querySelectorAll("svg")) {
    if ((s.getAttribute("aria-label") || "").toLowerCase() === "search" && isVisible(s)) {
      icon = s;
      break;
    }
  }
  if (!icon) return { found: false, cx: null, cy: null };
  let node = icon;
  let unit = null;
  for (let d = 0; d < 8 && node; d++) {
    const role = node.getAttribute && node.getAttribute("role");
    const pointer = getComputedStyle(node).cursor === "pointer";
    if (node.tagName === "BUTTON" || node.tagName === "A" || role === "button" || pointer) {
      unit = node;
      break;
    }
    node = node.parentElement;
  }
  const t = unit || icon;
  const r = t.getBoundingClientRect();
  return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
};

const SEARCH_RESULTS = (username) => {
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
  const pageHost = (location.hostname || "").toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const wanted = String(username || "").toLowerCase().replace(/^@/, "");
  const rows = [];
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    let segments = [];
    try {
      const u = new URL(a.getAttribute("href"), location.href);
      const h = (u.hostname || "").toLowerCase();
      if (h === "" || h === pageHost || h === "www.instagram.com" || h === "instagram.com") {
        segments = u.pathname.split("/").filter(Boolean);
      }
    } catch {
      continue;
    }
    if (segments.length !== 1 || RESERVED.has(segments[0]) || !USERNAME.test(segments[0])) continue;
    const anchor = a.getBoundingClientRect();
    if (anchor.x < 250 || anchor.y < 90) continue;
    let row = a;
    for (let d = 0; d < 8 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 30 && r.height <= 120) break;
    }
    const r = row.getBoundingClientRect();
    const user = segments[0].toLowerCase();
    rows.push({
      user,
      exact: user === wanted,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
    });
  }
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = `${r.cx},${r.cy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
};

const CURRENT_HANDLE = () => {
  const segments = (location.pathname || "").split("/").filter(Boolean);
  return segments.length ? segments[0].toLowerCase() : "";
};

// --- fixtures (same shape as browser-session.test.ts) -------------------
function searchBar(dataset, open) {
  return `<div id="searchbar" style="position:fixed;left:370px;top:22px;width:524px;z-index:10;">
  <div style="display:flex;align-items:center;width:524px;height:48px;border:1px solid #bbb;background:#fff;border-radius:8px;">
    <svg id="searchicon" aria-label="Search" style="width:20px;height:20px;margin:0 10px;cursor:pointer;"><circle cx="9" cy="9" r="7" fill="none" stroke="#8e8e8e"/><line x1="14" y1="14" x2="20" y2="20" stroke="#8e8e8e" stroke-width="2"/></svg>
    <input id="q" type="text" placeholder="Search" aria-label="Search input" style="flex:1;border:none;outline:none;font-size:16px;${open ? "" : "display:none;"}"/>
  </div>
  <div id="results" style="display:none;position:fixed;left:370px;top:86px;width:524px;background:#fff;border:1px solid #bbb;"></div>
  <script>
    (function () {
      var DATASET = ${JSON.stringify(dataset)};
      var input = document.getElementById("q");
      var results = document.getElementById("results");
      var icon = document.getElementById("searchicon");
      function row(u) {
        var r = document.createElement("div");
        r.style.cssText = "display:flex;align-items:center;width:524px;height:60px;";
        var av = document.createElement("a");
        av.href = "/" + u + "/";
        av.textContent = "avatar";
        av.style.cssText = "display:block;width:40px;height:40px;margin:0 12px 0 16px;overflow:hidden;";
        var nm = document.createElement("a");
        nm.href = "/" + u + "/";
        nm.textContent = u;
        nm.style.cssText = "display:block;font-size:16px;";
        r.appendChild(av);
        r.appendChild(nm);
        r.addEventListener("click", function () { location.href = "/" + u + "/"; });
        return r;
      }
      function render() {
        var q = input.value.trim().toLowerCase();
        results.innerHTML = "";
        var any = false;
        for (var i = 0; i < DATASET.length; i++) {
          var u = DATASET[i];
          if (q === "" || u.indexOf(q) === 0) { results.appendChild(row(u)); any = true; }
        }
        if (!any) for (var j = 0; j < DATASET.length; j++) results.appendChild(row(DATASET[j]));
        results.style.display = q !== "" || document.activeElement === input ? "block" : "none";
      }
      // No blur re-render: a trusted click on a row blurs the input on
      // mousedown, and re-rendering (innerHTML) would replace the row between
      // mousedown and mouseup, retargeting the click to the container. The
      // live site's dropdown survives the blur (2026-11-20 probe), so the
      // fixture keeps the rows until the next input/Escape.
      input.addEventListener("input", render);
      input.addEventListener("focus", render);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") results.style.display = "none";
      });
      icon.addEventListener("click", function () { input.style.display = ""; input.focus(); render(); });
      if (${open}) input.focus();
    })();
  </script>
</div>`;
}

const homePage =
  '<!doctype html><html><head><title>Home</title></head><body>' +
  '<header><nav><a href="/me/">me</a></nav></header>' +
  "<main><h1>home</h1></main>" +
  searchBar(["alice", "carol", "alicex", "carole"], false) +
  "</body></html>";

const profilePage = (user, open) =>
  `<!doctype html><html><head><title>Fixture Profile</title></head>
<body><main><div id="fHost"><button id="f" aria-pressed="true">FollowingDown chevron icon</button></div></main>${searchBar(
    ["alice", "carol", "alicex", "carole"],
    open,
  )}
<script>
  document.getElementById("f").addEventListener("click", () => {
    const b = document.getElementById("f");
    b.textContent = "Follow";
    b.setAttribute("aria-pressed", "false");
  });
</script>
</body></html>`;

async function main() {
  const pages = {
    home: homePage,
    alice: profilePage("alice", true),
    alicex: profilePage("alicex", true),
    carol: profilePage("carol", true),
    carole: profilePage("carole", true),
  };
  const server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/^\/+|\/+$/g, "")).toLowerCase();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(pages[name] ?? "Not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/`;

  const dir = await mkdtemp(join(tmpdir(), "igpm-verify-"));
  const context = await chromium.launchPersistentContext(dir, {
    headless: true,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await context.newPage();
    const failures = [];
    const check = (label, ok) => {
      say(ok ? "OK" : "FAIL", label);
      if (!ok) failures.push(label);
    };

    await page.goto(`${base}home/`, { waitUntil: "domcontentloaded" });

    // 1. Fresh page: input hidden, icon present (the modern feed shape).
    const input0 = await page.evaluate(SEARCH_INPUT);
    check("fresh page: no visible input", input0.found === false);
    const icon = await page.evaluate(SEARCH_ICON);
    say("icon", icon);
    check("fresh page: search icon found", icon.found === true && icon.cx !== null);

    // 2. Icon click reveals the input (bounded wait, like the agent).
    await page.mouse.click(icon.cx, icon.cy);
    let input = { found: false };
    for (let i = 0; i < 20 && !input.found; i++) {
      await sleep(100);
      input = await page.evaluate(SEARCH_INPUT);
    }
    say("input after icon click", input);
    check("icon click reveals the input", input.found === true);

    // 3. Focus, clear, type; the exact row appears (with a lookalike behind).
    await page.mouse.click(input.cx, input.cy);
    await sleep(150);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("alice", { delay: 50 });
    let rows = [];
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      rows = await page.evaluate(SEARCH_RESULTS, "alice");
      if (rows.some((r) => r.exact)) break;
    }
    say("rows for 'alice'", rows);
    check(
      "exact row present, lookalike ranked behind",
      rows.some((r) => r.exact && r.user === "alice") &&
        rows.some((r) => r.user === "alicex" && !r.exact),
    );

    // 4. Click the exact row; the landed handle must read back "alice".
    const exact = rows.find((r) => r.exact);
    await page.mouse.click(exact.cx, exact.cy);
    let handle = "";
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      handle = await page.evaluate(CURRENT_HANDLE);
      if (handle === "alice") break;
    }
    say("landed", { handle, url: page.url() });
    check("landed on the intended profile", handle === "alice");
    check("the lookalike was NOT the destination", !page.url().includes("/alicex/"));

    // 5. Persisted box: on the profile the input is open; type "carol".
    const input2 = await page.evaluate(SEARCH_INPUT);
    check("search box persists on the profile (open variant)", input2.found === true);
    await page.mouse.click(input2.cx, input2.cy);
    await sleep(150);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("carol", { delay: 50 });
    let rows2 = [];
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      rows2 = await page.evaluate(SEARCH_RESULTS, "carol");
      if (rows2.some((r) => r.exact)) break;
    }
    say("rows for 'carol'", rows2);
    check("exact 'carol' row over lookalike 'carole'", rows2.some((r) => r.exact && r.user === "carol") && rows2.some((r) => r.user === "carole" && !r.exact));
    const exact2 = rows2.find((r) => r.exact);
    await page.mouse.click(exact2.cx, exact2.cy);
    handle = "";
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      handle = await page.evaluate(CURRENT_HANDLE);
      if (handle === "carol") break;
    }
    say("landed", { handle, url: page.url() });
    check("item 2: landed on the intended profile", handle === "carol");

    // 6. No exact match: suggestions only, never an empty list.
    const input3 = await page.evaluate(SEARCH_INPUT);
    check("search box persists on item 2's profile", input3.found === true);
    await page.mouse.click(input3.cx, input3.cy);
    await sleep(150);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("zzqx_nomatch", { delay: 30 });
    await sleep(300);
    const rows3 = await page.evaluate(SEARCH_RESULTS, "zzqx_nomatch");
    say("rows for a no-match query", { count: rows3.length, hasExact: rows3.some((r) => r.exact) });
    check("no-match renders suggestions, none exact", rows3.length > 0 && !rows3.some((r) => r.exact));

    say(failures.length === 0 ? "ALL CHECKS PASSED" : "FAILURES", failures);
    process.exitCode = failures.length === 0 ? 0 : 1;
  } finally {
    await context.close().catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    server.closeAllConnections?.();
    server.close(() => {});
  }
}

await main();
