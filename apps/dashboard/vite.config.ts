import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { defineConfig } from "vite";

const API_PORT = Number(process.env.IGPM_PORT ?? 4321);

/**
 * Vite config for the dashboard.
 *
 * - React Compiler runs via `@rolldown/plugin-babel` with the preset exported
 *   by `@vitejs/plugin-react` v6 (the inline `babel` option was removed in
 *   v6; see docs/feasibility/stack-integrations.md §4). No manual
 *   useMemo/useCallback/memo — the compiler handles memoization.
 * - In dev, `/api` is proxied to the running local server (same-origin from
 *   the app's point of view, so the session cookie and Host checks work
 *   unchanged). In production the Elysia server serves this build.
 */
export default defineConfig({
  plugins: [
    react(),
    babel({
      presets: [reactCompilerPreset()],
      // The react compiler optimizes React components, so it must only run on
      // the dashboard's own sources. Workspace packages (domain/application/…)
      // are plain TypeScript with no React, and the compiler's parser rejects
      // their syntax (e.g. the `export type` re-exports in domain's index) —
      // exclude them. node_modules stays excluded (the plugin's default).
      exclude: [/[/\\]node_modules[/\\]/, /[/\\]packages[/\\]/],
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": `http://127.0.0.1:${API_PORT}`,
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
