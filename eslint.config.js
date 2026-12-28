import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/*.d.ts",
      "**/coverage/**",
      // Scratch dir for live-page census probes and their artifacts (kept for
      // reference; one-off scripts, not product code).
      "**/job-tmp/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/dashboard/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    // Plain-JS files (the Playwright agent) run under Node, not the browser:
    // declare the Node globals `no-undef` needs (types files are exempt from
    // `no-undef` by the typescript-eslint overrides above, .mjs files are not).
    // `document`/`location`/`window`/`getComputedStyle` additionally appear
    // inside the agent's page functions, which Playwright serializes into the
    // browser — they never execute in the Node process, but the linter cannot
    // tell.
    files: ["**/*.mjs", "**/*.js"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        URL: "readonly",
        Buffer: "readonly",
        document: "readonly",
        location: "readonly",
        window: "readonly",
        getComputedStyle: "readonly",
        // `fetch` appears inside the agent's page functions (the direct-API
        // fast path's in-page fetch — ADR 0028), which Playwright serializes
        // into the browser; it never executes in the Node process.
        fetch: "readonly",
      },
    },
  },
  {
    // The dashboard's service worker runs in a browser ServiceWorkerGlobalScope:
    // declare the `self` global `no-undef` needs (the .js override above is
    // Node-oriented and does not include it).
    files: ["apps/dashboard/public/sw.js"],
    languageOptions: {
      globals: {
        self: "readonly",
      },
    },
  },
  {
    // scripts/ tooling runs under Bun (`bun scripts/…`), unlike the agent .mjs
    // above: declare the Bun and web-standard globals no-undef needs.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        Bun: "readonly",
        fetch: "readonly",
        AbortSignal: "readonly",
        TextDecoder: "readonly",
      },
    },
  },
);
