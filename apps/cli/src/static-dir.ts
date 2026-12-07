import { embeddedAssetDir, pathExists } from "@instaanalyzer/infrastructure";
import { fileURLToPath } from "node:url";

/**
 * The built dashboard directory, when it exists.
 *
 * Two forms:
 *  - Source checkout (`bun start`): `apps/dashboard/dist`, resolved relative
 *    to this file's URL (`fileURLToPath` — correct on Windows drive letters).
 *  - Compiled binary (`bun build --compile --asset=apps/dashboard/dist`): the
 *    dashboard is embedded and located through `Bun.embeddedFiles` (portable
 *    on every platform — see `embedded-assets.ts`). `import.meta.url` cannot
 *    be trusted in the compiled binary — under `--bytecode` it points at the
 *    build machine's source path — so the source-relative candidate simply
 *    misses there and the embedded lookup takes over.
 */
export async function resolveStaticDir(): Promise<string | undefined> {
  const candidate = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));
  if (await pathExists(candidate)) return candidate;
  // "dist/index.html" matches the dashboard shell under the --asset base name
  // used by scripts/build-executable.mjs; embeddedAssetDir returns its virtual
  // directory, or undefined when nothing is embedded (a source checkout
  // without a build).
  return embeddedAssetDir("dist/index.html");
}