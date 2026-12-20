/**
 * Portable access to files embedded in a compiled executable (ADR 0019/0020).
 *
 * `bun build --compile --asset=<path>` embeds a file or a directory tree into
 * the executable. At runtime the assets are listed by `Bun.embeddedFiles`
 * (each entry a `Blob` carrying its embedded `name` — a directory asset keeps
 * its base name as the first path segment, a file asset is the bare basename).
 * This module is the single place that turns an asset name into something the
 * app can use:
 *
 *  - bytes, for a single embedded file — read the Blob directly, with no
 *    virtual-filesystem path involved at all;
 *  - a virtual filesystem path, for directory trees served through `Bun.file`
 *    (the dashboard).
 *
 * Portability: virtual paths are never hardcoded per asset. The mount layout
 * is derived here — from `import.meta.dir` when Bun virtualizes it (a
 * non-bytecode compiled executable), falling back to the documented scheme
 * root under `--bytecode`, where `import.meta.dir` points at the build
 * machine's source directory instead (a Bun gotcha — AGENTS.md). The scheme
 * root is platform-specific: `/$bunfs/root` on POSIX, `B:/~BUN/root` on
 * Windows (Bun only recognises the `B:\~BUN\` / `B:/~BUN/` prefixes as
 * embedded paths there — a `/$bunfs/...` path is treated as a real filesystem
 * path and `Bun.file` cannot read it).
 *
 * `Bun.isStandaloneExecutable` is the cheap compiled-mode signal: unlike
 * `Bun.embeddedFiles.length > 0`, reading it materializes no Blob objects, so
 * it is safe to call at startup in binaries that embed large assets.
 */

/** Bun's internal virtual filesystem scheme for embedded assets (POSIX). */
const BUNFS_SCHEME = "/$bunfs/";
/** Bun's documented virtual root (POSIX), used when `import.meta.dir` is not virtualized. */
const BUNFS_ROOT = "/$bunfs/root";
/**
 * Bun's virtual filesystem scheme on Windows. The canonical form uses
 * backslashes (`B:\~BUN\`); the public form uses forward slashes
 * (`B:/~BUN/`). `/$bunfs/...` is NOT recognised as an embedded path on
 * Windows — Bun's standalone-path check only matches the `B:\~BUN\` /
 * `B:/~BUN/` prefixes there — so the POSIX scheme must never be used on this
 * platform (a `/$bunfs/...` path is treated as a real filesystem path and
 * `Bun.file` cannot read it).
 */
const WIN_BUNFS_SCHEME = "B:\\~BUN\\";
const WIN_BUNFS_PUBLIC_SCHEME = "B:/~BUN/";
/**
 * Bun's documented virtual root on Windows, in the public forward-slash form:
 * the module key is posix-style on Windows by design, so this is the form that
 * joins cleanly (POSIX semantics) and that `Bun.file` looks up most directly.
 */
const WIN_BUNFS_ROOT = "B:/~BUN/root";

/**
 * An entry of `Bun.embeddedFiles`. The 1.4.5 types declare the array as plain
 * `Blob`s; the runtime (and Bun's docs) attach the embedded `name` to each.
 */
export interface EmbeddedFile extends Blob {
  /** The asset name as embedded — relative to the `--asset` root. */
  readonly name: string;
}

function embeddedFileList(): readonly EmbeddedFile[] {
  return Bun.embeddedFiles as readonly EmbeddedFile[];
}

/**
 * True when running from a `bun build --compile` executable; false in a
 * source checkout (and in a `BUN_BE_BUN=1` child, which runs as the Bun CLI).
 */
export function isCompiledExecutable(): boolean {
  return Bun.isStandaloneExecutable;
}

/**
 * Find an embedded asset by name. Directory assets are embedded as
 * `<dirname>/<relative>` and file assets as the bare basename, so a match
 * accepts the exact name or a `/`-suffixed one — the lookup then works
 * regardless of the `--asset` path shape the build used.
 */
export function findEmbeddedAsset(name: string): EmbeddedFile | undefined {
  return embeddedFileList().find((file) => file.name === name || file.name.endsWith(`/${name}`));
}

/**
 * The virtual root the embedded files are readable under (see the module doc):
 * `import.meta.dir` when Bun virtualizes it, the platform's documented scheme
 * root otherwise. On Windows the virtualized `import.meta.dir` is the
 * backslash form (`B:\~BUN\root`) — normalised to the public forward-slash
 * form so the POSIX joins below stay POSIX-shaped.
 */
function virtualRoot(): string {
  const dir = import.meta.dir;
  if (dir.startsWith(BUNFS_SCHEME)) return dir;
  if (dir.startsWith(WIN_BUNFS_SCHEME) || dir.startsWith(WIN_BUNFS_PUBLIC_SCHEME)) {
    return dir.replaceAll("\\", "/");
  }
  return process.platform === "win32" ? WIN_BUNFS_ROOT : BUNFS_ROOT;
}

/**
 * The readable virtual path of an embedded asset (e.g.
 * `/$bunfs/root/agent-payload.tar.gz`), or undefined when the asset is not
 * embedded. The path is POSIX-shaped on every platform — never pass it through
 * `node:path`'s win32 helpers, which would rewrite it into a real-filesystem
 * path `Bun.file` cannot read.
 */
export function embeddedAssetPath(name: string): string | undefined {
  const file = findEmbeddedAsset(name);
  return file === undefined ? undefined : `${virtualRoot()}/${file.name}`;
}

/**
 * The virtual directory containing the named asset (its parent directory), or
 * undefined when the asset is not embedded.
 */
export function embeddedAssetDir(name: string): string | undefined {
  const path = embeddedAssetPath(name);
  if (path === undefined) return undefined;
  const lastSlash = path.lastIndexOf("/");
  return lastSlash > 0 ? path.slice(0, lastSlash) : path;
}

/**
 * True for paths under Bun's virtual embedded-filesystem scheme (any platform):
 * `/$bunfs/...` on POSIX, `B:/~BUN/...` / `B:\~BUN\...` on Windows. These keep
 * POSIX join semantics in `serveStatic` (the win32 helpers would rewrite a
 * POSIX virtual path into a real-filesystem path `Bun.file` cannot read).
 */
export function isEmbeddedVirtualPath(path: string): boolean {
  return (
    path.startsWith(BUNFS_SCHEME) ||
    path.startsWith(WIN_BUNFS_PUBLIC_SCHEME) ||
    path.startsWith(WIN_BUNFS_SCHEME)
  );
}