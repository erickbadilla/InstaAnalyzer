/**
 * Read-only census of https://www.instagram.com/accounts/hide_story_and_live_from/
 * (2026-11-19). Same contract as the earlier profile cuses: the user's own
 * visible persistent profile, the page as the user sees it, NO clicks, NO
 * form changes, NO credential reads. One bounded scroll is a read gesture
 * (it only reveals lazily loaded rows) and is undone by scrolling back.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const PROFILE_DIR =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";
const OUT = new URL(".", import.meta.url).pathname;

mkdirSync(OUT, { recursive: true });

const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  headless: false,
  viewport: { width: 1280, height: 900 },
});
const page = (context.pages()[0] ?? null) || (await context.newPage());

try {
  await page.goto("https://www.instagram.com/accounts/hide_story_and_live_from/", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  // Hydration race (the profile header lesson): read at two points in time.
  const early = await page
    .evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyLen: document.body?.textContent?.length ?? 0,
      links: [...document.querySelectorAll("a[href]")].length,
    }))
    .catch(() => null);
  await page.waitForTimeout(3_500);
  const settled = await page
    .evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyLen: document.body?.textContent?.length ?? 0,
      bodyText: (document.body?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
      links: [...document.querySelectorAll("a[href]")].length,
    }))
    .catch(() => null);
  console.log(JSON.stringify({ early, settled }, null, 2));

  const census = await page
    .evaluate(() => {
      const norm = (t) => (t || "").replace(/\s+/g, " ").trim();
      const profileHref = (h) =>
        typeof h === "string" && /^\/[a-zA-Z0-9._]{1,40}\/?$/.test(h) && !/^(\/channels|\/explore|\/accounts|\/stories|\/direct|\/p|\/reel)/.test(h);

      const links = [...document.querySelectorAll("a[href]")].filter((a) => profileHref(a.getAttribute("href")));

      // Row candidates: the smallest ancestor of a profile link that is a
      // plausible list row (wide enough, reasonable height).
      const rowOf = (a) => {
        let el = a;
        for (let i = 0; i < 8 && el; i++) {
          const r = el.getBoundingClientRect();
          if (r.width >= 250 && r.height >= 40 && r.height <= 200) return el;
          el = el.parentElement;
        }
        return null;
      };
      const rows = [...new Set(links.map(rowOf).filter(Boolean))];

      // Checkbox-ish controls inside the first rows.
      const controlIn = (row) => {
        if (!row) return null;
        const c = row.querySelector("[role=checkbox],[role=switch],input[type=checkbox],button[aria-pressed],[aria-checked]");
        if (!c) return null;
        return {
          tag: c.tagName,
          role: c.getAttribute("role"),
          ariaChecked: c.getAttribute("aria-checked"),
          ariaPressed: c.getAttribute("aria-pressed"),
          ariaLabel: norm(c.getAttribute("aria-label")).slice(0, 80) || null,
          type: c.getAttribute("type"),
          text: norm(c.textContent).slice(0, 40) || null,
        };
      };

      // Search / filter inputs on the page.
      const inputs = [...document.querySelectorAll("input, [role=searchbox], [role=combobox]")].map((i) => ({
        tag: i.tagName,
        type: i.getAttribute("type"),
        role: i.getAttribute("role"),
        placeholder: i.getAttribute("placeholder"),
        ariaLabel: norm(i.getAttribute("aria-label")).slice(0, 60) || null,
      }));

      const buttons = [...document.querySelectorAll("button")]
        .map((b) => ({ text: norm(b.textContent).slice(0, 40), ariaLabel: norm(b.getAttribute("aria-label")).slice(0, 60) || null }))
        .filter((b) => b.text || b.ariaLabel);

      return {
        url: location.href,
        headings: [...document.querySelectorAll("h1,h2,h3,[role=heading]")].map((h) => norm(h.textContent).slice(0, 80)).slice(0, 12),
        rowProfileLinks: links.length,
        distinctRows: rows.length,
        firstRows: rows.slice(0, 3).map((r) => {
          const link = r.querySelector("a[href]");
          return {
            href: link?.getAttribute("href"),
            rowText: norm(r.textContent).slice(0, 100),
            control: controlIn(r),
            html: r.outerHTML.replace(/\s+/g, " ").slice(0, 700),
          };
        }),
        checkedRows: rows.filter((r) => controlIn(r)?.ariaChecked === "true" || controlIn(r)?.ariaPressed === "true").length,
        uncheckedRows: rows.filter((r) => {
          const c = controlIn(r);
          return c && c.ariaChecked !== "true" && c.ariaPressed !== "true";
        }).length,
        inputs,
        buttons: buttons.slice(0, 25),
        // The scrollable list container (for lazy-load detection).
        scrollables: [...document.querySelectorAll("div,main,section")]
          .filter((el) => {
            const s = getComputedStyle(el);
            return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
          })
          .slice(0, 5)
          .map((el) => ({ tag: el.tagName, role: el.getAttribute("role"), clientH: el.clientHeight, scrollH: el.scrollHeight })),
      };
    })
    .catch((error) => ({ error: String(error) }));
  console.log(JSON.stringify(census, null, 2));

  await page.screenshot({ path: `${OUT}hidestory-1.png` });

  // One bounded scroll: is the list lazy-loading?
  const lazy = await page
    .evaluate(() => {
      const els = [...document.querySelectorAll("div,main,section")].filter((el) => {
        const s = getComputedStyle(el);
        return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
      });
      if (!els.length) return { scrolled: false };
      const el = els.reduce((a, b) => (b.scrollHeight > a.scrollHeight ? b : a));
      const before = el.querySelectorAll("a[href]").length;
      el.scrollTop = el.scrollHeight;
      return { scrolled: true, linksBefore: before, clientH: el.clientHeight, scrollH: el.scrollHeight };
    })
    .catch(() => ({ error: "scroll failed" }));
  console.log(JSON.stringify(lazy));
  await page.waitForTimeout(2_500);
  const after = await page
    .evaluate(() => ({
      links: [...document.querySelectorAll("a[href]")].length,
      scrollBottom: document.scrollingElement ? document.scrollingElement.scrollTop + document.scrollingElement.clientHeight >= document.scrollingElement.scrollHeight - 5 : null,
    }))
    .catch(() => null);
  console.log(JSON.stringify(after));
  await page.screenshot({ path: `${OUT}hidestory-2.png` });

  writeFileSync(`${OUT}hidestory.html`, await page.content());
  console.log("HTML saved to job-tmp/hidestory.html");
} finally {
  await context.close();
}
