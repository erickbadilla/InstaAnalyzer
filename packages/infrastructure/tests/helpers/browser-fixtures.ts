/**
 * HTML fixture generators for the browser-session tests (spec §23: hermetic,
 * no live Instagram). Pure string builders — no imports, no I/O — shared by
 * browser-collection.test.ts and the browser-actions-*.test.ts suites.
 *
 * The fixtures reproduce the live Instagram DOM shapes the agent relies on
 * (2026-11-18/19/20/22 census): profile pages with clickable-count modals,
 * the unfollow / search / hide-story / close-friends / block action pages,
 * and the loopback search home. Per-function doc comments carry the layout
 * details each one reproduces.
 */

/* ------------------------------------------------------------------ */
/* Fixture profile pages with clickable-count modals                   */
/* ------------------------------------------------------------------ */

/** Per-list row rendering options for {@link profileFixture}. */
export interface FixtureRowOptions {
  /** The display name renders as a sibling span, not inside the anchor. */
  withNames?: boolean;
  /** OLD layout row button: an `aria-pressed` follow button, pressed on odd indices. */
  withButton?: boolean;
  /**
   * NEW layout row button (the live modal, 2026-11-18): NO `aria-pressed` —
   * the follow state is the button's TEXT ("Following" / "Follow"), pressed
   * on odd indices. Takes effect where `withButton` is unset.
   */
  textState?: boolean;
  /** A "Remove" button per row plus a confirm dialog (the removeFollower flow). */
  withRemove?: boolean;
  /** What the confirm dialog does when its button is clicked. */
  onConfirm?: "removeRow" | "removeButton" | "noop";
  /** Rows that carry no Remove button. */
  noButton?: string[];
  /** "Load" two rows per modal scroll (lazy loading). */
  lazy?: boolean;
  /**
   * The stats row mounts ~400ms after load, mimicking the live profile —
   * a client-rendered shell whose header hydrates a few hundred ms after
   * `domcontentloaded` (live probe, 2026-11-19). The agent must wait for it.
   */
  deferredStats?: boolean;
  /** The stats row never mounts at all (a true layout change). */
  noStats?: boolean;
  /**
   * HYDRATION RACE: the stats row markup is present at load, but its click
   * handlers are wired only ~400ms later — the live failure mode (2026-11-19
   * remove-follower run): a click on the not-yet-hydrated label opens
   * nothing. The agent must confirm the click and retry.
   */
  ghostStats?: boolean;
  /**
   * DRIFTED CLICK: the FIRST click on the followers count opens the
   * FOLLOWING list (the two counts sit side by side on the live header);
   * later clicks open the right list. The agent must check which list
   * opened and recover.
   */
  crossClickOnce?: boolean;
  /**
   * CAPPED LAZY LOAD: the lazy modal stops loading rows after `loadCap` rows
   * even if the list has more — simulating a lazy-load stall where the list
   * never reaches the header total. Used to test the collection shortfall guard.
   */
  loadCap?: number;
  /**
   * PER-OPEN SLICE (live probe 2026-12-26): the server RE-ORDERS the list per
   * open, so each open yields a DIFFERENT slice. `rotatePerOpen` rotates the
   * list by that many positions per open; combined with `loadCap` (a prefix),
   * each open renders a different slice and the union across opens converges to
   * the full list — the small-list stall the scan's multi-open accumulation
   * must ride. Unset (0) = the deterministic re-feed the hard-cap simulation
   * relies on (a re-open re-feeds the SAME rows).
   */
  rotatePerOpen?: number;
  /**
   * VIRTUALIZED LIST (live observation 2026-12-26): the modal renders only a
   * WINDOW of rows at a time (spacers reflect the full height), so scrolling
   * shows a DIFFERENT window and earlier rows leave the DOM. `virtualize` is
   * the window size in rows. The scan's per-window accumulation + incremental
   * scroll must capture the whole list in ONE open. Unset = all rows rendered.
   */
  virtualize?: number;
  /**
   * GRAPHQL LIST SOURCE: the modal fetches paginated `edge_followed_by` pages
   * from `/api/graphql` as it opens (the network truth the agent intercepts).
   * `gqlList` is the total row count served. Used to test the GraphQL capture.
   */
  gqlList?: number;
  /**
   * The avatar `<img>` src for every row. When unset the fixture renders a
   * query-less fake CDN URL (the probed layout's host family); the avatar
   * collect test points it at the local fixture server (loopback http).
   */
  avatarSrc?: string;
  /**
   * Page-level (read from the base options): every modal open fires a beacon
   * to `/__igpm-modal-open`, which the test's fixture server counts. Lets a
   * test observe how many times the agent re-opened a list modal — e.g. that
   * the scan's resume-test SKIPPED the wasted re-scroll retry on a hard-capped
   * list (one open) instead of re-opening it (two opens). Fire-and-forget; a
   * server that does not handle the path simply 404s it.
   */
  trackModalOpens?: boolean;
  /**
   * Page-level (read from the base options): the profile fires its user-data
   * GraphQL query (census 2026-12-25) — a fetch to `/api/graphql` carrying the
   * target's TRUE `is_private` flag. The test server answers with the option's
   * value. This is the followed-private shape: NO wall text (the viewer
   * follows the target, so its lists are visible) but the account IS private.
   * `userId` (optional) is the target's IG user id (`user.pk`) — the direct-API
   * fast path's key (ADR 0028); the server echoes it back so the agent captures
   * `targetUserId`. Fire-and-forget; a server that does not handle the path
   * simply 404s it.
   */
  privacySignal?: { isPrivate: boolean; userId?: string };
  /**
   * Page-level (read from the base options): after this many milliseconds the
   * page APPENDS a challenge/restriction screen's wording to the body (the
   * stats row stays). Models a restriction appearing mid-run — the agent's
   * bounded `describe` polls must hard-stop on it (never fall back past a
   * restriction). Used by the collect fast-path restricted test: a deferred
   * stats row delays the header read (and thus the fast path's first poll)
   * past the challenge, so the fast path — not the job's pre-list check — is
   * what observes the restriction.
   */
  challengeAfterMs?: number;
}

/**
 * A fixture profile page mirroring the real Instagram profile the agent
 * drives (live DOM, 2026-11-18): a header whose nav links the viewer's own
 * profile, an @handle, and the follower/following counts — each stat is ONE
 * element whose text combines number and label ("6 Followers"), the live
 * form, with the label mirrored in a nested link. Clicking a count opens
 * its list as a `role=dialog` modal over the profile (closed with Escape);
 * rows are three columns — avatar link, username link with the display name
 * in a sibling span, action button — exactly like the live modal. `lazy`
 * "loads" two rows per modal scroll: the fixed-height dialog plus tall rows
 * guarantee it scrolls, and the top reset after each load makes the agent's
 * next scroll fire the event again.
 */
export function profileFixture(
  self: string,
  lists: { followers: string[]; following: string[] },
  base: FixtureRowOptions = {},
  followersOpts: FixtureRowOptions = {},
  followingOpts: FixtureRowOptions = {},
): string {
  // JSON on purpose: the values are serialized into the page; the page
  // script itself uses only plain string concatenation (a regex literal
  // written into a template literal would lose its backslash to the
  // literal's escape handling).
  const materialize = (extra: FixtureRowOptions): string =>
    JSON.stringify({
      withNames: extra.withNames ?? base.withNames ?? false,
      withButton: extra.withButton ?? base.withButton ?? false,
      textState: extra.textState ?? base.textState ?? false,
      withRemove: extra.withRemove ?? base.withRemove ?? false,
      onConfirm: extra.onConfirm ?? base.onConfirm ?? "removeRow",
      noButton: extra.noButton ?? base.noButton ?? [],
      lazy: extra.lazy ?? base.lazy ?? false,
      loadCap: extra.loadCap ?? base.loadCap ?? null,
      rotatePerOpen: extra.rotatePerOpen ?? base.rotatePerOpen ?? 0,
      virtualize: extra.virtualize ?? base.virtualize ?? null,
      gqlList: extra.gqlList ?? base.gqlList ?? null,
      avatarSrc: extra.avatarSrc ?? base.avatarSrc ?? null,
    });
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body>
<header>
  <nav><a href="/${self}/">${self}</a></nav>
  <h1>${self}</h1>
  <div class="stats" id="statsHost"></div>
</header>
<main></main>
<script>
  const FOLLOWERS = ${JSON.stringify(lists.followers)};
  const FOLLOWING = ${JSON.stringify(lists.following)};
  const SELF = ${JSON.stringify(self)};
  const FOLLOWERS_OPTS = ${materialize(followersOpts)};
  const FOLLOWING_OPTS = ${materialize(followingOpts)};
  const PAGE_OPTS = ${JSON.stringify({
    deferredStats: base.deferredStats ?? false,
    noStats: base.noStats ?? false,
    ghostStats: base.ghostStats ?? false,
    crossClickOnce: base.crossClickOnce ?? false,
    trackModalOpens: base.trackModalOpens ?? false,
    privacySignal: base.privacySignal ?? null,
    challengeAfterMs: base.challengeAfterMs ?? null,
  })};
  function makeRow(u, i, o) {
    const row = document.createElement("div");
    // Three columns like the live modal: avatar link, username link (display
    // name in a SIBLING span, not inside the anchor), action button. Tall
    // rows: the fixed-height modal scrolls.
    row.style.cssText = "display: flex; align-items: center; min-height: 120px;";
    let action = "";
    if (o.withRemove) {
      if (!o.noButton.includes(u)) action = '<button data-u="' + u + '">Remove</button>';
    } else if (o.withButton) {
      // OLD layout: the state is aria-pressed; the text follows it.
      action =
        '<button aria-pressed="' + (i % 2 ? "true" : "false") + '">' +
        (i % 2 ? "Following" : "Follow") +
        "</button>";
    } else if (o.textState) {
      // NEW layout (the live modal): NO aria-pressed — the state is text.
      action = "<button>" + (i % 2 ? "Following" : "Follow") + "</button>";
    }
    // A dot becomes a space in the display-name span ("user.one" → "user
    // one"); underscores stay raw so the "text equals username" case is
    // covered. The anchor text is always the raw username, as on the live
    // site.
    const display = o.withNames ? u.replace(".", " ") : "";
    // The avatar column renders a native <img> (the probed live layout). The
    // default src is a query-less fake CDN URL (the allowlist's host family);
    // the avatar collect test points it at the local fixture server.
    const avatar = o.avatarSrc || "https://fake-avatar.fbcdn.net/v/" + u;
    row.innerHTML =
      '<div style="width:44px;height:44px;flex:none"><a href="/' + u + '/"><img src="' + avatar + '" width="44" height="44" alt="" style="width:44px;height:44px;display:block;background:#ddd"></a></div>' +
      '<div style="flex:1"><a href="/' + u + '/">' + u + "</a>" +
      (display ? '<span class="display">' + display + "</span>" : "") +
      "</div>" +
      (action ? '<div style="flex:none">' + action + "</div>" : "");
    return row;
  }
  // Per-modal-id open counter (for rotatePerOpen — the per-open slice).
  const modalOpenCounts = {};
  function openModal(id, all, o) {
    if (PAGE_OPTS.trackModalOpens) {
      // Beacon so the test's fixture server can count modal opens (see
      // FixtureRowOptions.trackModalOpens). Fire-and-forget; a 404 is fine.
      fetch("/__igpm-modal-open?m=" + encodeURIComponent(id)).catch(() => {});
    }
    // PER-OPEN SLICE (live probe 2026-12-26): the server RE-ORDERS the list per
    // open, so each open yields a DIFFERENT slice. rotatePerOpen rotates the
    // list by that many positions per open; with loadCap (a prefix) each open
    // renders a different slice and the union converges to the full list.
    // Unset (0) = the deterministic re-feed the hard-cap simulation relies on.
    modalOpenCounts[id] = (modalOpenCounts[id] || 0) + 1;
    const rot = o.rotatePerOpen
      ? ((((modalOpenCounts[id] - 1) * o.rotatePerOpen) % all.length) + all.length) % all.length
      : 0;
    const rows = rot === 0 ? all : all.slice(rot).concat(all.slice(0, rot));
    const old = document.getElementById(id);
    if (old) old.remove();
    let loaded = o.lazy ? 2 : rows.length;
    const d = document.createElement("div");
    d.id = id;
    d.setAttribute("role", "dialog");
    d.style.cssText =
      "position: fixed; top: 0; left: 0; width: 600px; height: 200px; " +
      "overflow-y: auto; background: white; z-index: 10;";
    document.body.appendChild(d);
    // The live modal carries a "Followers" / "Following" title; the agent
    // reads it to detect a click that drifted to the neighboring count.
    const title = id === "followersModal" ? "Followers" : "Following";
    // GRAPHQL LIST SOURCE: fetch paginated pages as the modal opens; the agent
    // intercepts these responses (network truth) to fill the capture.
    if (o.gqlList) {
      const kind = id === "followersModal" ? "followers" : "following";
      const total = o.gqlList;
      (async () => {
        for (let cursor = 0; cursor < total; cursor += 25) {
          await fetch(
            "/api/graphql?u=" + encodeURIComponent(id) + "&kind=" + kind + "&total=" + total + "&cursor=" + cursor,
          ).catch(() => {});
        }
      })();
    }
    // VIRTUALIZED: render only a window of rows (spacers reflect the full
    // height); each scroll re-renders the window at the new offset. The agent's
    // incremental scroll + per-window union must capture all rows in one open.
    if (o.virtualize) {
      const rowH = 120; // matches makeRow's min-height
      const win = o.virtualize;
      const renderWindow = () => {
        const start = Math.max(0, Math.floor(d.scrollTop / rowH));
        d.innerHTML = "<h2>" + title + "</h2>";
        const top = document.createElement("div");
        top.style.height = start * rowH + "px";
        d.appendChild(top);
        for (let i = start; i < Math.min(start + win, rows.length); i++) {
          d.appendChild(makeRow(rows[i], i, o));
        }
        const bot = document.createElement("div");
        bot.style.height = Math.max(0, rows.length - start - win) * rowH + "px";
        d.appendChild(bot);
      };
      renderWindow();
      d.addEventListener("scroll", renderWindow);
      return;
    }
    function render() {
      d.innerHTML = '<h2>' + title + '</h2>';
      for (let i = 0; i < Math.min(loaded, rows.length); i++) d.appendChild(makeRow(rows[i], i, o));
      if (o.withRemove) {
        for (const b of d.querySelectorAll("button[data-u]")) {
          b.addEventListener("click", () => {
            const u = b.getAttribute("data-u");
            const c = document.createElement("div");
            c.setAttribute("role", "dialog");
            c.style.cssText =
              "position: fixed; top: 40%; left: 40%; background: white; padding: 8px; z-index: 20;";
            c.innerHTML = '<p>Remove this follower?</p><button id="cf">Remove follower</button>';
            document.body.appendChild(c);
            c.querySelector("#cf").addEventListener("click", () => {
              c.remove();
              if (o.onConfirm === "removeRow") {
                for (const r of d.querySelectorAll("div")) {
                  const a = r.querySelector("a");
                  if (a && a.getAttribute("href") === "/" + u + "/") { r.remove(); return; }
                }
              } else if (o.onConfirm === "removeButton") {
                b.remove();
              }
            });
          });
        }
      }
      d.scrollTop = 0; // force a fresh movement on the next scroll
    }
    render();
    d.addEventListener("scroll", () => {
      // CAPPED LAZY LOAD: if loadCap is set (a number), stop loading at that
      // count even if the list has more — simulates a lazy-load stall. The
      // serialized value is null when unset (Math.min(null, n) coerces to 0,
      // so the != null check is load-bearing here).
      const maxLoad = o.loadCap != null ? Math.min(o.loadCap, rows.length) : rows.length;
      if (o.lazy && loaded < maxLoad) {
        loaded = Math.min(maxLoad, loaded + 2);
        render();
      }
    });
  }
  // The live handler sits on the stat's link; the agent's trusted mouse
  // click lands on the innermost node and bubbles up to it. The live profile
  // is a client-rendered shell — its stats row hydrates a few hundred ms
  // after domcontentloaded (live probe, 2026-11-19) — so the row is MOUNTED
  // by this script: immediately by default, ~400ms later for deferredStats,
  // never for noStats (a true layout change).
  const STATS_HTML =
    '<div class="stat" id="postsStat"><span>3 Posts</span></div>' +
    '<div class="stat" id="followersStat"><a href="#" role="link"><span>' +
    FOLLOWERS.length +
    ' Followers</span></a></div>' +
    '<div class="stat" id="followingStat"><a href="#" role="link"><span>' +
    FOLLOWING.length +
    ' Following</span></a></div>';
  let followersCrossed = false;
  function mountStats(attach) {
    const host = document.getElementById("statsHost");
    if (!host) return;
    host.innerHTML = STATS_HTML;
    if (attach === false) return; // markup only: the handlers are not wired yet.
    // crossClickOnce: the first click drifts to the NEIGHBORING count (the
    // live counts sit side by side); later clicks open the right list.
    host.querySelector("#followersStat a").addEventListener("click", () => {
      const crossed = followersCrossed || !PAGE_OPTS.crossClickOnce;
      followersCrossed = true;
      openModal(
        crossed ? "followersModal" : "followingModal",
        crossed ? FOLLOWERS : FOLLOWING,
        crossed ? FOLLOWERS_OPTS : FOLLOWING_OPTS,
      );
    });
    host.querySelector("#followingStat a").addEventListener("click", () => openModal("followingModal", FOLLOWING, FOLLOWING_OPTS));
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      for (const d of document.querySelectorAll('[role="dialog"]')) d.remove();
    }
  });
  if (PAGE_OPTS.noStats) {
    // never mount — the stats row is absent (layout change).
  } else if (PAGE_OPTS.ghostStats) {
    // The live hydration race: the markup is at domcontentloaded, the click
    // handlers wire a few hundred ms later.
    mountStats(false);
    setTimeout(() => mountStats(true), 400);
  } else if (PAGE_OPTS.deferredStats) {
    setTimeout(mountStats, 400); // the live hydration delay
  } else {
    mountStats(true);
  }
  if (PAGE_OPTS.privacySignal) {
    // The profile's user-data GraphQL query (census 2026-12-25): the page
    // fetches /api/graphql carrying the target's own user object with the
    // TRUE is_private flag. The fixture server answers with the option's
    // value; the agent matches on data.user.username === target. The pk param
    // (the target's user id, ADR 0028) rides the query when the option carries
    // it — the server echoes it back so the agent captures targetUserId.
    // Fire-and-forget — a server that does not handle the path simply 404s it.
    fetch(
      "/api/graphql?u=" +
        encodeURIComponent(SELF) +
        "&private=" +
        (PAGE_OPTS.privacySignal.isPrivate ? "1" : "0") +
        (PAGE_OPTS.privacySignal.userId
          ? "&pk=" + encodeURIComponent(PAGE_OPTS.privacySignal.userId)
          : ""),
    ).catch(() => {});
  }
  if (PAGE_OPTS.challengeAfterMs !== null) {
    // A restriction appearing mid-run (challengeAfterMs): after the delay,
    // APPEND a challenge screen's wording to the body (the stats row stays, so
    // a header read already in flight still succeeds). The agent's bounded
    // describe polls must hard-stop on it — never fall back past a
    // restriction. The wording matches the agent's RESTRICTED_TEXT heuristic.
    setTimeout(() => {
      const el = document.createElement("p");
      el.textContent = "We've detected unusual activity. Confirm it's you.";
      document.body.appendChild(el);
    }, PAGE_OPTS.challengeAfterMs);
  }
</script>
</body></html>`;
}

/* ------------------------------------------------------------------ */
/* Tracked-target scan fixtures (spec `account-tracking`)              */
/* ------------------------------------------------------------------ */
/*
 * Third-party profile pages for the `scanProfile` fixture tests. The live DOM
 * facts are grounded in the 2026-12-23 census (the agent file header +
 * docs/feasibility §5.10): the private wall reads "This profile is private"
 * with the header counts VISIBLE (but the lists walled), the not-found page
 * reads "Sorry, this page isn't available." with no counts, and the
 * rate-limit interstitial is a "try again later" text fallback.
 */

/**
 * A fixture of a THIRD-PARTY private profile's wall (census 2026-12-23):
 * "This profile is private" + "Follow to see their photos and videos." The
 * header counts ARE visible on the wall (a counts-only read is complete), but
 * clicking a count opens NOTHING (the list is walled) — the counts render as
 * anchors with no click handler, exactly like the live wall.
 */
export function privateWallFixture(
  username: string,
  counts: { followers: number; following: number; posts?: number },
): string {
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body>
<header>
  <nav><a href="/${username}/">${username}</a></nav>
  <h1>${username}</h1>
  <div class="stats">
    <div class="stat"><span>${counts.posts ?? 0} Posts</span></div>
    <div class="stat"><a href="#" role="link"><span>${counts.followers} Followers</span></a></div>
    <div class="stat"><a href="#" role="link"><span>${counts.following} Following</span></a></div>
  </div>
</header>
<main>
  <p>This profile is private</p>
  <p>Follow to see their photos and videos.</p>
</main>
</body></html>`;
}

/**
 * A fixture of Instagram's not-found page (census 2026-12-23): title "Page not
 * found • Instagram", body "Sorry, this page isn't available. ..." No header
 * counts; detected by body text, not the HTTP status.
 */
export function notFoundFixture(): string {
  return `<!doctype html><html><head><title>Page not found • Instagram</title></head>
<body>
<main>
  <p>Sorry, this page isn't available.</p>
  <p>The link you followed may be broken, or the page may have been removed.</p>
  <a href="/">Go back to Instagram.</a>
</main>
</body></html>`;
}

/**
 * A fixture of Instagram's rate-limit interstitial (NOT reachable in the
 * 2026-12-23 probe — a bounded-poll text fallback). The scan hard-stops with
 * reason `rate_limited`.
 */
export function rateLimitFixture(): string {
  return `<!doctype html><html><head><title>Instagram</title></head>
<body>
<main>
  <p>Sorry, something went wrong.</p>
  <p>Try again later.</p>
</main>
</body></html>`;
}

/**
 * A fixture of Instagram's challenge / security screen (the hard-stop path).
 * The scan stops with reason `challenge` and never auto-retries.
 */
export function challengeFixture(): string {
  return (
    "<!doctype html><html><head><title>Challenge</title></head>" +
    "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>"
  );
}

/* ------------------------------------------------------------------ */
/* Supervised actions against fixture pages (ADR 0013)                 */
/* ------------------------------------------------------------------ */

/**
 * Fixture profile page for the unfollow action. The agent navigates to
 * `profileBaseUrl + username + "/"`, so the profiles are served over loopback
 * HTTP (a file:// URL cannot end in a path segment). Kinds:
 * - `following`: the button reads "Following"; the click opens a confirm
 *   dialog and flips it to "Follow" — a verified unfollow.
 * - `follow`: already not following — the run reports `already_done`.
 * - `stuck`: the click opens a dialog whose button does not match, and the
 *   button never flips — the read-back must fail it, never assume success.
 * - `challenge`: a restriction screen — the run stops for user review.
 *
 * Options (2026-11-18 live probe): `deferred` mounts the button 400ms after
 * load — the live profile button hydrates ~308ms after `domcontentloaded`,
 * the header's twin — so the agent's bounded wait must catch it. `noButton`
 * never mounts it — a layout with no follow control at all.
 */
export function unfollowProfileFixture(
  kind: "following" | "follow" | "stuck" | "challenge",
  opts: {
    deferred?: boolean;
    noButton?: boolean;
    /** Renders the global search bar on this profile (see searchBarFixture). */
    withSearch?: { dataset: string[]; open?: boolean };
  } = {},
): string {
  if (kind === "challenge") {
    return (
      "<!doctype html><html><head><title>Challenge</title></head>" +
      "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>"
    );
  }
  const pressed = kind !== "follow";
  const behavior =
    kind === "following"
      ? "pressed = false; btn.textContent = 'Follow'; btn.setAttribute('aria-pressed', 'false');" +
        "const d = document.createElement('div'); d.setAttribute('role', 'dialog');" +
        "d.style.display = 'block';" +
        "d.innerHTML = '<p>Stop following?</p><button id=\"c\">Unfollow</button>';" +
        "document.body.appendChild(d);" +
        "d.querySelector('#c').addEventListener('click', () => d.remove());"
      : kind === "stuck"
        ? "const d = document.createElement('div'); d.setAttribute('role', 'dialog');" +
          "d.style.display = 'block';" +
          "d.innerHTML = '<p>Something went wrong.</p><button id=\"c\">Not now</button>';" +
          "document.body.appendChild(d);" +
          "d.querySelector('#c').addEventListener('click', () => d.remove());"
        : ""; // "follow": the item ends before any click.
  // The live "Following" button concatenates its chevron icon's accessible
  // text to the label ("FollowingDown chevron icon", 2026-11-18); the agent
  // matches by prefix, and this fixture keeps that case covered. A plain
  // "Follow" (not following) has no chevron.
  const label = pressed ? "FollowingDown chevron icon" : "Follow";
  // Static by default; deferred/noButton leave the host empty and let the
  // mount below (or not) supply the button. `btn` is a `let` so the
  // late-mounted button is what the click handler sees.
  const staticButton =
    opts.deferred || opts.noButton
      ? ""
      : `<button id="f" aria-pressed="${pressed ? "true" : "false"}">${label}</button>`;
  const searchBar = opts.withSearch
    ? searchBarFixture(opts.withSearch.dataset, opts.withSearch.open ?? false)
    : "";
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body><main><div id="fHost">${staticButton}</div></main>${searchBar}
<script>
  const PAGE_OPTS = ${JSON.stringify({
    deferred: opts.deferred ?? false,
    noButton: opts.noButton ?? false,
  })};
  let btn = document.getElementById("f");
  let pressed = ${pressed};
  function bind() {
    if (!btn || btn.__bound) return;
    btn.__bound = true;
    btn.addEventListener("click", () => {
      if (!pressed) return;
      ${behavior}
    });
  }
  bind();
  if (PAGE_OPTS.noButton) {
    // never mount — the profile renders without any follow control.
  } else if (PAGE_OPTS.deferred) {
    // The live hydration delay (308ms measured, 2026-11-18).
    setTimeout(() => {
      const b = document.createElement("button");
      b.id = "f";
      b.setAttribute("aria-pressed", String(pressed));
      b.textContent = ${JSON.stringify(label)};
      document.getElementById("fHost").appendChild(b);
      btn = b;
      bind();
    }, 400);
  }
</script>
</body></html>`;
}

export const loginPageFixture =
  "<!doctype html><html><head><title>Login</title></head><body><p>Log in</p></body></html>";

/**
 * Fixture mirror of the GLOBAL search bar (2026-11-20 census, see the agent
 * file header): a fixed top bar (magnifying-glass icon + text input) and a
 * results dropdown that filters `dataset` by prefix and — like production —
 * shows SUGGESTIONS (every row) when the query matches nothing, never an
 * empty list. Rows sit in the census's dropdown region (x≥250, y≥90) so the
 * agent's SEARCH_RESULTS accepts them, and the ROW is the clickable unit
 * (a click anywhere in it routes to the profile — the same unit that
 * production makes clickable). Row hrefs are root-relative, so the bar works
 * on the loopback home and the loopback profile pages alike.
 *
 * `open` models the box PERSISTING across client-side navigations (the live
 * input survives an SPA route and is gone after a full document reload): the
 * input is visible on load, so the agent's one-shot probe finds it without
 * the icon click.
 */
export function searchBarFixture(dataset: string[], open: boolean): string {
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
        // The row is the clickable unit (the live dropdown's whole row routes).
        r.addEventListener("click", function () {
          location.href = "/" + u + "/";
        });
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
        // No match: production renders suggestions, never an empty dropdown.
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
      icon.addEventListener("click", function () {
        input.style.display = "";
        input.focus();
        render();
      });
      if (${open}) input.focus();
    })();
  </script>
</div>`;
}

/** The loopback home page for the search-path tests: nav + the search bar. */
export function searchHomeFixture(dataset: string[]): string {
  return (
    `<!doctype html><html><head><title>Home</title></head><body>` +
    '<header><nav><a href="/me/">me</a></nav></header>' +
    "<main><h1>home</h1></main>" +
    searchBarFixture(dataset, false) +
    "</body></html>"
  );
}

/**
 * The viewer's OWN profile page for the removeFollower action: the same
 * clickable-count layout as the collection fixture, whose followers modal
 * carries "Remove" buttons whose confirm performs `onConfirm` — the three
 * ways Instagram could react, which map to the three verification tiers.
 * `lazy` reuses the two-rows-per-scroll behavior to exercise the
 * scroll-to-find loop. The agent reaches it at `profileBaseUrl + self +
 * "/"` (self read from the session's nav bar), so it is served by the
 * loopback profile server as route "me".
 */
export function actionProfileFixture(
  followers: string[],
  opts: {
    lazy?: boolean;
    onConfirm?: "removeRow" | "removeButton" | "noop";
    noButton?: string[];
    /** The live hydration race: the stats handlers wire ~400ms after the markup. */
    ghostStats?: boolean;
    /** The stats row never mounts at all (a true layout change). */
    noStats?: boolean;
    /** The first click on the followers count drifts to the following list. */
    crossClickOnce?: boolean;
  } = {},
): string {
  return profileFixture(
    "me",
    { followers, following: [] },
    {
      withRemove: true,
      onConfirm: opts.onConfirm,
      noButton: opts.noButton,
      lazy: opts.lazy,
      ghostStats: opts.ghostStats,
      noStats: opts.noStats,
      crossClickOnce: opts.crossClickOnce,
    },
  );
}

/** Options for {@link hideStoryFixture}. */
export interface HideStoryFixtureOptions {
  /** Usernames that start hidden (filled check, blue); the rest are visible. */
  hidden?: string[];
  /**
   * The rows mount ~400ms after load — the live shell race (census 2026-11-19:
   * 0 rows at domcontentloaded, ~52 within 3.5s). The agent must wait.
   */
  ghostRows?: boolean;
  /** The list never hydrates (a true layout change). */
  noRows?: boolean;
  /** No list search box — the flow must fall back to the scroll scan. */
  noSearch?: boolean;
  /** The row click never flips the state (a stuck commit). */
  noFlip?: boolean;
  /**
   * A "Done" bar appears after a toggle and commits pending flips — the
   * agent's commit-control fallback path.
   */
  commitBar?: boolean;
  /**
   * The commit re-renders the list (wbloks re-sorts): the clicked row's node
   * leaves the DOM while the re-render is in flight, and the pool returns
   * after a delay. The read-back can only re-find the row by re-asserting
   * the search filter — exactly the live post-click window.
   */
  resortOnFlip?: boolean;
  /** The list lazy-loads two rows per scroll (tall rows, fixed-height list). */
  lazy?: boolean;
}

/**
 * A fixture of Instagram's "Hide story from" settings page (census 2026-11-19,
 * "wbloks" layout): a search box, then one row per follower — a bold username
 * `<span>` (NOT a link), a gray display name, and a `role="button"` toggle
 * with `pointer-events: none`; the ROW is the clickable unit (inline
 * `cursor: pointer`). The state is the toggle icon's mask token — a filled
 * check (`circle-check__filled`, blue) means hidden, the outline circle
 * (`circle__outline`, gray) means visible — exactly the live semantics. The
 * pristine page carries no Done/Save control, so by default a row click
 * commits (flips) immediately; `commitBar` models the Done-bar variant.
 * A decoy search box lives in the `<header>` (the live top bar) so the
 * agent's "last search box outside the header" rule is exercised.
 */
export function hideStoryFixture(usernames: string[], opts: HideStoryFixtureOptions = {}): string {
  return `<!doctype html><html><head><title>Settings</title></head>
<body style="margin:0">
<header style="height:50px;border-bottom:1px solid #eee">
  <h2 style="margin:8px">Settings</h2>
  <div style="padding:8px">
    <input type="text" placeholder="Search" id="topSearch" style="width:200px;height:28px">
  </div>
</header>
<main style="padding:16px">
  <h2>Hide story from</h2>
  <p>Hide all photos and videos you add to your story from specific people. This also hides your live videos.</p>
  ${
    opts.noSearch
      ? ""
      : '<input type="text" placeholder="Search" id="listSearch" style="width:300px;height:32px">'
  }
  <div id="list" style="height:200px;overflow-y:auto"></div>
  <div id="bar" style="display:none;position:fixed;bottom:0;left:0;right:0;padding:8px;background:#fff;border-top:1px solid #eee">
    <button id="done" style="height:32px;padding:0 16px">Done</button>
  </div>
</main>
<script>
  const NAMES = ${JSON.stringify(usernames)};
  const HIDDEN = new Set(${JSON.stringify(opts.hidden ?? [])});
  const OPTS = ${JSON.stringify({
    noRows: opts.noRows ?? false,
    noFlip: opts.noFlip ?? false,
    commitBar: opts.commitBar ?? false,
    lazy: opts.lazy ?? false,
    ghostRows: opts.ghostRows ?? false,
    resortOnFlip: opts.resortOnFlip ?? false,
  })};
  const ICONS = {
    hidden: "data:image/svg+xml;utf8,icons/generated/circle-check__filled__24-4x.png",
    visible: "data:image/svg+xml;utf8,icons/generated/circle__outline__24-4x.png",
  };
  const COLORS = { hidden: "rgb(74, 93, 249)", visible: "rgb(219, 219, 219)" };
  const list = document.getElementById("list");
  const bar = document.getElementById("bar");
  const search = document.getElementById("listSearch");
  let pending = null;

  function pool() {
    // The search box filters the list by substring, like the live page.
    const q = (search?.value ?? "").trim().toLowerCase();
    return NAMES.filter((u) => q === "" || u.toLowerCase().includes(q));
  }

  function paintRow(row) {
    const icon = row.querySelector(".icon");
    if (!icon) return;
    const state = HIDDEN.has(row.dataset.u) ? "hidden" : "visible";
    icon.style.backgroundColor = COLORS[state];
    icon.style.width = "24px";
    icon.style.height = "24px";
    icon.style.webkitMaskImage = "url('" + ICONS[state] + "')";
    icon.style.maskImage = "url('" + ICONS[state] + "')";
    icon.style.webkitMaskSize = "24px 24px";
    icon.style.maskSize = "24px 24px";
  }

  function makeRow(u) {
    const row = document.createElement("div");
    // The live row: pointer-events auto + cursor pointer inline (the
    // clickable unit), space-between columns. Tall (like the modal fixture's
    // rows): two of them already overflow the 200px list, so the list
    // scrolls and the lazy load / scroll-scan can fire.
    row.style.cssText =
      "pointer-events: auto; cursor: pointer; display: flex; align-items: center; " +
      "justify-content: space-between; min-height: 120px; padding: 4px 8px;";
    row.dataset.u = u;
    const left = document.createElement("div");
    left.style.cssText = "display: flex; align-items: center; flex: 1; min-width: 0;";
    left.innerHTML =
      '<div aria-label="Profile picture of ' + u + '" style="width:44px;height:44px;border-radius:50%;background:#ddd;flex:none"></div>' +
      '<span style="font-weight:600;margin-left:8px">' + u + "</span>" +
      '<span style="font-weight:400;color:rgb(111,118,128);margin-left:8px">' +
      u.replace(".", " ") + "</span>";
    // The toggle: pointer-events none — the click passes through to the row.
    const toggle = document.createElement("div");
    toggle.setAttribute("role", "button");
    toggle.setAttribute("aria-label", "Toggle checkbox");
    toggle.style.cssText = "pointer-events: none; width: 24px; height: 24px; flex: none;";
    const icon = document.createElement("div");
    icon.className = "icon";
    toggle.appendChild(icon);
    row.appendChild(left);
    row.appendChild(toggle);
    paintRow(row);
    // One listener per row, ever: __bound guards the re-render re-creation.
    if (!row.__bound) {
      row.__bound = true;
      row.addEventListener("click", () => onRowClick(row.dataset.u));
    }
    return row;
  }

  function onRowClick(u) {
    if (OPTS.noFlip) {
      if (OPTS.commitBar) {
        // The toggle stays pending; the Done bar appears to commit it.
        pending = u;
        bar.style.display = "block";
      }
      return;
    }
    // The live page commits on the click (no Done/Save in the pristine page).
    if (HIDDEN.has(u)) HIDDEN.delete(u);
    else HIDDEN.add(u);
    if (OPTS.resortOnFlip) {
      // Live wbloks behavior (the post-click window): the commit triggers a
      // re-sort — the row leaves the DOM, the search filter resets, and the
      // re-rendered list is lazy (top rows only). The row comes back only if
      // the filter is re-asserted; a bare poll of the re-sorted list never
      // re-finds it.
      list.innerHTML = "";
      if (search) search.value = "";
      pending = null;
      bar.style.display = "none";
      // The re-sorted list re-mounts lazily (top rows only); the cleared
      // filter means the target — past the first batch — is absent until the
      // filter is re-asserted.
      setTimeout(() => {
        list.innerHTML = "";
        if (OPTS.noRows) return;
        for (const u of pool().slice(0, 2)) list.appendChild(makeRow(u));
      }, 1_200);
      return;
    }
    const row = [...list.children].find((r) => r.dataset.u === u);
    if (row) paintRow(row);
  }

  // Re-render the visible rows from the (filtered) pool; new row nodes bind
  // themselves inside makeRow.
  function render() {
    list.innerHTML = "";
    pending = null;
    bar.style.display = "none";
    if (!OPTS.noRows) {
      for (const u of pool()) list.appendChild(makeRow(u));
    }
  }

  // The Done bar commits the pending toggle (the fallback-commit variant).
  document.getElementById("done").addEventListener("click", () => {
    if (pending === null) return;
    HIDDEN.add(pending);
    const row = [...list.children].find((r) => r.dataset.u === pending);
    if (row) paintRow(row);
    pending = null;
    bar.style.display = "none";
  });

  if (search) search.addEventListener("input", render);

  // Lazy loading: two rows at first, then two more per scroll-to-bottom. No
  // top reset (the live list keeps its position; the appended rows extend
  // the scrollable height, so the agent's next scroll fires the event again).
  function loadMore() {
    const p = pool();
    if (list.children.length >= p.length) return;
    let added = 0;
    for (const u of p) {
      if (added >= 2) break;
      if ([...list.children].some((r) => r.dataset.u === u)) continue;
      list.appendChild(makeRow(u));
      added++;
    }
  }

  function onScroll() {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 5) loadMore();
  }
  list.addEventListener("scroll", onScroll);

  function initial() {
    if (OPTS.lazy) {
      if (!OPTS.noRows) {
        for (const u of pool().slice(0, 2)) list.appendChild(makeRow(u));
      }
    } else if (!OPTS.noRows) {
      render();
    }
  }

  if (OPTS.ghostRows) {
    // The live shell race (census 2026-11-19): rows hydrate ~3.5s after
    // domcontentloaded; the fixture compresses it to 400ms.
    setTimeout(initial, 400);
  } else {
    initial();
  }
</script>
</body></html>`;
}

/** Options for {@link closeFriendsFixture}. */
export interface CloseFriendsFixtureOptions {
  /**
   * The rows mount ~500ms after load — the live shell race (census 2026-11-22:
   * rows + panel search render ~2s after domcontentloaded). The agent must
   * wait.
   */
  ghostRows?: boolean;
  /** The list never hydrates (a true layout change). */
  noRows?: boolean;
  /** No panel search box — unrendered people cannot be reached. */
  noSearch?: boolean;
  /** The row click never flips the state (a stuck commit). */
  noFlip?: boolean;
  /**
   * The commit re-renders the list (wbloks re-sort): the clicked row's node
   * leaves the DOM and the list re-mounts after a delay. The read-back can
   * only re-find the row by username (the exact-match search fallback).
   */
  resortOnFlip?: boolean;
}

/**
 * A fixture of Instagram's Close Friends settings page (census 2026-11-22,
 * accounts/close_friends/): a "Close friends" heading, the panel's own
 * Search box, and one row per person the account FOLLOWS — a bold username
 * `<span>` (NOT a link), a gray display name, and a 24px `role="button"`
 * "Toggle checkbox" circle. The circle's mask token encodes CLOSE FRIENDS
 * membership (a different state from the story page's): a filled check
 * (`circle-check__filled`, indigo) means IS in the list, the outline circle
 * (`circle__outline`, gray) means is not. There is no Done/Save bar: a row
 * click commits.
 *
 * Two live behaviors the story fixture does not have (census 2026-11-22):
 * the page renders AT MOST 200 rows (a hard cap — there is no lazy load
 * past it), and the panel's search box is a GLOBAL people search — typing
 * debounces, shows a spinner, and REPLACES the list with matches from the
 * whole following pool (a no-match settles to a SILENT EMPTY list); clearing
 * restores it. The panel scrolls in an inner container, as on the live
 * settings page. A decoy search box lives in the `<header>` (the live top
 * bar) so the agent's "last search box outside the header" rule is exercised.
 */
export function closeFriendsFixture(
  following: string[],
  inList: string[],
  opts: CloseFriendsFixtureOptions = {},
): string {
  return `<!doctype html><html><head><title>Settings</title></head>
<body style="margin:0">
<header style="height:50px;border-bottom:1px solid #eee">
  <h2 style="margin:8px">Settings</h2>
  <div style="padding:8px">
    <input type="text" placeholder="Search" id="topSearch" style="width:200px;height:28px">
  </div>
</header>
<main style="padding:16px">
  <h2>Close friends</h2>
  <p>We don't send notifications when people are added to or removed from your Close Friends list.</p>
  ${
    opts.noSearch
      ? ""
      : '<input type="text" placeholder="Search" id="listSearch" style="width:300px;height:32px">'
  }
  <div id="list" style="height:200px;overflow-y:auto"></div>
  <div id="spinner" style="display:none;padding:8px;color:rgb(111,118,128)">&#8230;</div>
</main>
<script>
  const FOLLOWING = ${JSON.stringify(following)};
  const IN_LIST = new Set(${JSON.stringify(inList)});
  const CAP = 200; // the live hard render cap (census 2026-11-22)
  const OPTS = ${JSON.stringify({
    noRows: opts.noRows ?? false,
    noFlip: opts.noFlip ?? false,
    resortOnFlip: opts.resortOnFlip ?? false,
    ghostRows: opts.ghostRows ?? false,
  })};
  const ICONS = {
    in: "data:image/svg+xml;utf8,icons/generated/circle-check__filled__24-4x.png",
    out: "data:image/svg+xml;utf8,icons/generated/circle__outline__24-4x.png",
  };
  const COLORS = { in: "rgb(99, 102, 241)", out: "rgb(219, 219, 219)" };
  const list = document.getElementById("list");
  const spinner = document.getElementById("spinner");
  const search = document.getElementById("listSearch");
  let query = "";
  let timer = null;

  // The unfiltered view: the hard-capped rendered set (no lazy load past it).
  function unfiltered() {
    return FOLLOWING.slice(0, CAP);
  }
  // The live box is a GLOBAL people search: matches come from the WHOLE
  // pool (exact match first, then lookalikes) and REPLACE the list; a
  // no-match settles to a silent empty list.
  function results() {
    if (query === "") return unfiltered();
    const q = query.toLowerCase();
    return FOLLOWING.filter((u) => u.toLowerCase().includes(q))
      .sort((a, b) =>
        a.toLowerCase() === q ? -1 : b.toLowerCase() === q ? 1 : a.localeCompare(b),
      )
      .slice(0, 40);
  }
  function paintRow(row) {
    const icon = row.querySelector(".icon");
    if (!icon) return;
    const state = IN_LIST.has(row.dataset.u) ? "in" : "out";
    icon.style.backgroundColor = COLORS[state];
    icon.style.width = "24px";
    icon.style.height = "24px";
    icon.style.webkitMaskImage = "url('" + ICONS[state] + "')";
    icon.style.maskImage = "url('" + ICONS[state] + "')";
    icon.style.webkitMaskSize = "24px 24px";
    icon.style.maskSize = "24px 24px";
  }
  function makeRow(u) {
    const row = document.createElement("div");
    // The live row: pointer-events auto + cursor pointer inline (the
    // clickable unit), space-between columns, tall (the list scrolls).
    row.style.cssText =
      "pointer-events: auto; cursor: pointer; display: flex; align-items: center; " +
      "justify-content: space-between; min-height: 120px; padding: 4px 8px;";
    row.dataset.u = u;
    const left = document.createElement("div");
    left.style.cssText = "display: flex; align-items: center; flex: 1; min-width: 0;";
    left.innerHTML =
      '<div aria-label="Profile picture of ' + u + '" style="width:44px;height:44px;border-radius:50%;background:#ddd;flex:none"></div>' +
      '<span style="font-weight:600;margin-left:8px">' + u + "</span>" +
      '<span style="font-weight:400;color:rgb(111,118,128);margin-left:8px">' +
      u.replace(".", " ") + "</span>";
    // The toggle: pointer-events none — the click passes through to the row.
    const toggle = document.createElement("div");
    toggle.setAttribute("role", "button");
    toggle.setAttribute("aria-label", "Toggle checkbox");
    toggle.style.cssText = "pointer-events: none; width: 24px; height: 24px; flex: none;";
    const icon = document.createElement("div");
    icon.className = "icon";
    toggle.appendChild(icon);
    row.appendChild(left);
    row.appendChild(toggle);
    paintRow(row);
    // One listener per row, ever: __bound guards the re-render re-creation.
    if (!row.__bound) {
      row.__bound = true;
      row.addEventListener("click", () => onRowClick(row.dataset.u));
    }
    return row;
  }
  function render() {
    spinner.style.display = "none";
    list.innerHTML = "";
    if (OPTS.noRows) return;
    for (const u of results()) list.appendChild(makeRow(u));
  }
  // The live search signature: a debounce, a spinner, then the REPLACED
  // list (the fixture compresses the live ~0.5s + ~1-3.5s to 200ms each).
  function searchSettle() {
    list.innerHTML = "";
    spinner.style.display = "block";
    setTimeout(render, 200);
  }
  if (search) {
    search.addEventListener("input", () => {
      clearTimeout(timer);
      query = (search.value ?? "").trim();
      timer = setTimeout(searchSettle, 200);
    });
  }
  function onRowClick(u) {
    if (OPTS.noFlip) return;
    // The pristine page commits on the row click (no Done/Save bar).
    if (IN_LIST.has(u)) IN_LIST.delete(u);
    else IN_LIST.add(u);
    if (OPTS.resortOnFlip) {
      // The wbloks re-render: the row leaves the DOM, the list re-mounts
      // after a delay (the read-back must re-locate by username).
      list.innerHTML = "";
      spinner.style.display = "none";
      setTimeout(render, 1_200);
      return;
    }
    const row = [...list.children].find((r) => r.dataset.u === u);
    if (row) paintRow(row);
  }
  function initial() {
    if (OPTS.noRows) return;
    for (const u of unfiltered()) list.appendChild(makeRow(u));
  }
  if (OPTS.ghostRows) {
    // The live shell race (census 2026-11-22): rows + search hydrate ~2s
    // after domcontentloaded; the fixture compresses it to 500ms.
    setTimeout(initial, 500);
  } else {
    initial();
  }
</script>
</body></html>`;
}

export interface BlockedFixtureOptions {
  /**
   * The rows mount ~400ms after load behind a spinner — the live shell race
   * (census 2026-12-07: the heading renders ~0.3s, the ROWS ~0.8–1.2s).
   * The agent's readiness gate keys on ROWS, never on the heading, so the
   * bounded poll must catch the late mount.
   */
  ghostRows?: boolean;
  /** The heading renders but no rows ever do (a genuinely empty list). */
  noRows?: boolean;
  /** The page never renders the panel at all (a wrong-page / layout change). */
  noPanel?: boolean;
  /**
   * The avatar `<img>` src for every row. When unset the fixture renders a
   * query-less fake CDN URL (the probed layout's host family); the avatar
   * collect test points it at the local fixture server (loopback http).
   */
  avatarSrc?: string;
}

/**
 * A fixture of Instagram's blocked-accounts settings page (census
 * 2026-12-07, accounts/blocked_accounts/): a "Blocked accounts" heading and
 * one row per blocked person. The wbloks row family again — the username is
 * a BOLD `<span>` (fontWeight ≥ 600, NOT a link), the subtitle a gray span
 * (fontWeight 400), and the row's only semantic anchor is its Unblock
 * control: `div[role='button']` with aria-label "Unblock" whose inner span
 * is fontWeight 700. The rows carry NO profile anchors, and every row is
 * rendered at once (no lazy load — the live page renders all rows).
 *
 * The row IS the clickable unit around the control: the agent climbs from
 * each control to the narrowest ancestor holding exactly one Unblock
 * control and at least a row tall (≥40px), which is what this fixture's
 * row layout (min-height 60px, one control per row) exercises.
 */
export function blockedFixture(usernames: string[], opts: BlockedFixtureOptions = {}): string {
  return `<!doctype html><html><head><title>Blocked accounts</title></head>
<body style="margin:0">
<main style="padding:16px">
  ${opts.noPanel ? "" : "<h2>Blocked accounts</h2>"}
  <p>You blocked ${usernames.length} account${usernames.length === 1 ? "" : "s"}.</p>
  <div id="spinner" style="width:24px;height:24px;border:3px solid #eee;border-top-color:#363bff;border-radius:50"></div>
  <div id="list" style="margin-top:8px"></div>
</main>
<script>
  const NAMES = ${JSON.stringify(usernames)};
  const OPTS = ${JSON.stringify({
    ghostRows: opts.ghostRows ?? false,
    noRows: opts.noRows ?? false,
    noPanel: opts.noPanel ?? false,
    avatarSrc: opts.avatarSrc ?? null,
  })};
  const list = document.getElementById("list");
  const spinner = document.getElementById("spinner");

  function makeRow(u) {
    // The row: ≥40px tall (the agent's climb bound), one Unblock control
    // inside, a bold username span OUTSIDE any role=button element, and a
    // gray subtitle span. No anchors anywhere in the row. The avatar is a
    // native <img> (probe 2026-12-17) — default src a query-less fake CDN
    // URL; the avatar collect test points it at the local fixture server.
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;" +
      "min-height:60px;padding:4px 8px;border-bottom:1px solid #eee;";
    row.dataset.u = u;
    const avatar = document.createElement("img");
    avatar.src = OPTS.avatarSrc || "https://fake-avatar.fbcdn.net/v/" + u;
    avatar.width = 44;
    avatar.height = 44;
    avatar.alt = "";
    avatar.style.cssText = "width:44px;height:44px;flex:none;background:#ddd;";
    const left = document.createElement("div");
    left.style.cssText = "display:flex;flex-direction:column;min-width:0;";
    const name = document.createElement("span");
    name.style.fontWeight = "600";
    name.textContent = u;
    const sub = document.createElement("span");
    sub.style.fontWeight = "400";
    sub.style.color = "rgb(111,118,128)";
    sub.textContent = u.replace(".", " ");
    left.appendChild(name);
    left.appendChild(sub);
    // The Unblock control: role=button + aria-label, inner span fw 700
    // (the census's per-row semantic anchor). Clicking it "commits": the
    // row leaves the DOM and the list re-renders (the live re-render).
    const control = document.createElement("div");
    control.setAttribute("role", "button");
    control.setAttribute("aria-label", "Unblock");
    control.style.cssText = "padding:8px 12px;cursor:pointer;flex:none;";
    const label = document.createElement("span");
    label.style.fontWeight = "700";
    label.textContent = "Unblock";
    control.appendChild(label);
    control.addEventListener("click", () => {
      row.remove();
      if (list.children.length === 0) spinner.style.display = "none";
    });
    row.appendChild(avatar);
    row.appendChild(left);
    row.appendChild(control);
    return row;
  }

  function initial() {
    spinner.style.display = "none";
    if (OPTS.noPanel || OPTS.noRows) return;
    for (const u of NAMES) list.appendChild(makeRow(u));
  }

  if (OPTS.ghostRows) {
    // The live shell race (census 2026-12-07): the heading is up at ~0.3s
    // but the rows render ~0.8–1.2s behind the spinner; the fixture
    // compresses it to 400ms so the bounded poll is exercised.
    setTimeout(initial, 400);
  } else {
    initial();
  }
</script>
</body></html>`;
}

/**
 * A fixture of a profile page with the ⋯ OPTIONS menu (the block-state
 * oracle; census 2026-12-07). The menu is a PLAIN div (no role=menu — the
 * agent's MENU_ITEMS keys on content, not role) of `div[role='button']`
 * items with plain text: not-blocked → Block first; blocked → UNBLOCK
 * first. The ⋯ anchor re-enacts the LIVE variant (Phase-5 probe 2026-12-07,
 * /eminem/): a `div[role='button']` (32×32) whose accessible text "Options"
 * comes from an inner svg title — NOT a native `<button>` (the tag varies by
 * page variant; the agent's anchor query matches both). Clicking "Block"
 * opens a confirmation dialog (role=dialog)
 * whose affirmative button flips the state — the menu re-renders with
 * UNBLOCK and the native action-row button flips "Follow" → "Unblock"
 * (the second, fallback read-back signal).
 *
 * Kinds:
 * - `notBlocked`: the happy path — menu Block → dialog → flips to blocked.
 * - `blocked`: UNBLOCK from the start — a block run must report
 *   `already_done` without clicking anything.
 * - `stuck`: the dialog's button matches no affirmative verb and the state
 *   never flips — the read-back must FAIL the item, never assume success.
 * - `challenge`: a restriction screen — the run stops for user review.
 * - `unknownMenu`: the ⋯ button exists but the menu holds no recognized
 *   item — the state is unreadable, which is a failed item, never a guess.
 * - `noMenu`: the profile renders without any ⋯ button — the bounded
 *   hydration wait expires and the item fails explicitly.
 */
export function blockProfileFixture(
  kind: "notBlocked" | "blocked" | "stuck" | "challenge" | "unknownMenu" | "noMenu",
): string {
  if (kind === "challenge") {
    return (
      "<!doctype html><html><head><title>Challenge</title></head>" +
      "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>"
    );
  }
  const blocked = kind === "blocked";
  // The live anchor shape (census 2026-12-07, /eminem/): div[role=button],
  // 32×32, accessible text from the inner svg title — no aria-label, and a
  // div (not a native button). Geometry matters: the agent's isVisible gate
  // needs a non-zero rect.
  const optsButton =
    kind === "noMenu"
      ? ""
      : '<div id="opts" role="button" style="width:32px;height:32px;cursor:pointer;">' +
        '<svg role="img" aria-label="Options" width="16" height="16"><title>Options</title></svg></div>';
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body><main>
  <h1>Fixture</h1>
  <div id="actions"><button id="native">${blocked ? "Unblock" : "Follow"}</button></div>
  ${optsButton}
</main>
<div id="menu" style="display:none;position:fixed;left:120px;top:60px;background:#fff;border:1px solid #ccc;z-index:20;"></div>
<script>
  const KIND = ${JSON.stringify(kind)};
  let blocked = ${blocked};
  const menu = document.getElementById("menu");
  const native = document.getElementById("native");
  const opts = document.getElementById("opts");

  function renderMenu() {
    menu.innerHTML = "";
    const items =
      KIND === "unknownMenu"
        ? ["Log out"]
        : blocked
          ? ["Unblock", "Restrict", "Report", "Share to...", "About this account"]
          : ["Block", "Restrict", "Report", "Share to...", "About this account"];
    for (const text of items) {
      const item = document.createElement("div");
      item.setAttribute("role", "button");
      item.style.cssText = "padding:10px 16px;cursor:pointer;font-weight:600;";
      item.textContent = text;
      item.addEventListener("click", () => onItem(text));
      menu.appendChild(item);
    }
  }
  function onItem(text) {
    if (text.toLowerCase() !== "block") return; // Restrict/Report are out of scope.
    menu.style.display = "none";
    const d = document.createElement("div");
    d.setAttribute("role", "dialog");
    d.style.cssText =
      "display:block;position:fixed;left:30%;top:30%;background:#fff;" +
      "border:1px solid #ccc;padding:16px;z-index:30;";
    d.innerHTML =
      KIND === "stuck"
        ? "<p>Something went wrong.</p><button id='c'>Not now</button>"
        : "<p>Block this account?</p><button id='c'>Block</button>";
    document.body.appendChild(d);
    d.querySelector("#c").addEventListener("click", () => {
      if (KIND !== "stuck") {
        blocked = true;
        native.textContent = "Unblock";
        renderMenu(); // the menu re-renders in the blocked state
      }
      d.remove();
    });
  }
  if (opts) {
    opts.addEventListener("click", () => {
      renderMenu();
      menu.style.display = menu.style.display === "none" ? "block" : "none";
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") menu.style.display = "none";
  });
</script>
</body></html>`;
}
