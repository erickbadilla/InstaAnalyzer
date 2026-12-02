import { pathExists } from "@instaanalyzer/infrastructure";

/**
 * The built dashboard directory, when it exists.
 *
 * Two forms:
 *  - Source checkout (`bun start`): `apps/dashboard/dist`, resolved relative
 *    to this file's URL.
 *  - Compiled binary (`bun build --compile --asset=apps/dashboard/dist`): the
 *    dashboard is embedded in the executable under `/$bunfs/root/dist`, and
 *    `import.meta.url` points at the original build-machine source path —
 *    useless on the user's machine. The embedded path is used instead.
 */
export async function resolveStaticDir(): Promise<string | undefined> {
  const candidate = new URL("../../dashboard/dist", import.meta.url).pathname;
  if (await pathExists(candidate)) return candidate;
  const embedded = "/$bunfs/root/dist";
  return (await pathExists(embedded)) ? embedded : undefined;
}
