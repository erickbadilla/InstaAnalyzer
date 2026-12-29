import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

/**
 * Unit tests for the direct-API fast path's in-page fetch
 * (`FETCH_FRIENDSHIPS_PAGE`, ADR 0028 + the collect avatar carry, design D1).
 *
 * The agent is a top-level script (importing it starts the stdio loop), so the
 * in-page function is tested by extracting its REAL source from the agent file
 * and importing it as a module — the shipped code, not a copy. The function is
 * self-contained (fetch + JSON only, no DOM), so it runs directly in Bun
 * against a local HTTP server.
 *
 * The contract under test (task 1.1): with `carryAvatars` set (the collect
 * path) each user row carries `profile_pic_url`; with the option unset (the
 * tracking path) the signed URL is dropped exactly as before (security §13 —
 * a signed `profile_pic_url` must never ride a tracking row).
 */

const AGENT_PATH = join(import.meta.dir, "../src/browser/playwright-agent.mjs");

type FetchPageArg = {
  url: string;
  headers: Record<string, string>;
  carryAvatars?: boolean;
};
type FetchPageResult = {
  status: number;
  users: Array<{ username: string; full_name: string | null; profile_pic_url?: string | null }>;
  has_more: boolean | null;
  next_max_id: string | null;
  errorText: string | null;
};

/**
 * Extracts the `FETCH_FRIENDSHIPS_PAGE` source from the agent file and imports
 * it as a module. The function is a `const` arrow declaration; we export it so
 * the import yields the binding. The extraction is anchored on the declaration
 * and the first top-level `};` that closes it (the function body's own `};`
 * are indented, so they never match).
 */
async function loadFetchFriendshipsPage(dir: string) {
  const src = await readFile(AGENT_PATH, "utf-8");
  const start = src.indexOf("const FETCH_FRIENDSHIPS_PAGE");
  if (start < 0) throw new Error("FETCH_FRIENDSHIPS_PAGE not found in the agent source");
  const end = src.indexOf("\n};", start);
  if (end < 0) throw new Error("FETCH_FRIENDSHIPS_PAGE closing brace not found");
  const fnSrc = src.slice(start, end + 3); // through the closing "};"
  // Export the binding so the module import yields the function.
  const moduleSrc = fnSrc.replace(
    "const FETCH_FRIENDSHIPS_PAGE",
    "export const FETCH_FRIENDSHIPS_PAGE",
  );
  const modulePath = join(dir, "friendships-page.mjs");
  await writeFile(modulePath, moduleSrc);
  const mod = (await import(modulePath)) as { FETCH_FRIENDSHIPS_PAGE: (arg: FetchPageArg) => Promise<FetchPageResult> };
  return mod.FETCH_FRIENDSHIPS_PAGE;
}

describe("FETCH_FRIENDSHIPS_PAGE (in-page friendships fetch)", () => {
  let dir: string;
  let fetchPage: (arg: FetchPageArg) => Promise<FetchPageResult>;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "igpm-friendships-page-"));
    fetchPage = await loadFetchFriendshipsPage(dir);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("carryAvatars returns profile_pic_url; the tracking path (unset) drops it", async () => {
    // A local server serving one friendships page with signed avatar URLs.
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          users: [
            {
              username: "user.one",
              full_name: "User One",
              profile_pic_url: "https://cdn.example/avatar1.jpg?sig=abc",
            },
            {
              username: "user_two",
              full_name: "",
              profile_pic_url: "https://cdn.example/avatar2.jpg?sig=def",
            },
          ],
          has_more: false,
          next_max_id: null,
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/v1/friendships/123/followers/`;
    try {
      // The collect path (carryAvatars set): the signed URL rides back.
      const carried = await fetchPage({ url, headers: {}, carryAvatars: true });
      expect(carried.status).toBe(200);
      expect(carried.users).toHaveLength(2);
      expect(carried.users[0]!.profile_pic_url).toBe("https://cdn.example/avatar1.jpg?sig=abc");
      expect(carried.users[1]!.profile_pic_url).toBe("https://cdn.example/avatar2.jpg?sig=def");
      // The username/full_name still ride (unchanged shape).
      expect(carried.users[0]!.username).toBe("user.one");
      expect(carried.users[0]!.full_name).toBe("User One");
      expect(carried.users[1]!.full_name).toBeNull(); // empty full_name → null

      // The tracking path (carryAvatars unset): the URL is dropped (§13).
      const dropped = await fetchPage({ url, headers: {} });
      expect(dropped.status).toBe(200);
      expect(dropped.users).toHaveLength(2);
      for (const u of dropped.users) {
        expect("profile_pic_url" in u).toBe(false);
      }
    } finally {
      server.close();
    }
  });

  test("carryAvatars with a missing/empty profile_pic_url yields null (never fabricated)", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          users: [
            { username: "no.avatar", full_name: null }, // no profile_pic_url at all
            { username: "empty.avatar", full_name: null, profile_pic_url: "" }, // empty string
          ],
          has_more: false,
          next_max_id: null,
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/v1/friendships/123/followers/`;
    try {
      const carried = await fetchPage({ url, headers: {}, carryAvatars: true });
      expect(carried.users[0]!.profile_pic_url).toBeNull();
      expect(carried.users[1]!.profile_pic_url).toBeNull();
    } finally {
      server.close();
    }
  });
});
