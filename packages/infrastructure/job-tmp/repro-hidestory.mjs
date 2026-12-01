/**
 * Live reproduction of the app's hideStory run (2026-11-20).
 *
 * Runs the REAL playwright-agent.mjs (not a copy) against the user's own
 * visible persistent profile — the same co-process the app uses. All three
 * members are already hidden, so the expected outcome per item is
 * `already_done` (the flow stops before any click: zero side effects).
 * This exercises the parts the read-only probe could not: the search-box
 * typing, the live filter timing, and the full agent loop end to end.
 *
 * Visible window: it navigates to the "Hide story from" page and searches
 * for the three names; it does NOT toggle anything.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const AGENT = fileURLToPath(new URL("../src/browser/playwright-agent.mjs", import.meta.url));
const PROFILE =
  "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/browser-profiles/01M7EKAA1YGWMH4C6JBK8145QG";

const child = spawn("node", [AGENT], { stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (c) => process.stderr.write(`[agent] ${c}`));

let seq = 0;
const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof msg.id !== "number" || !pending.has(msg.id)) continue;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message ?? "agent error"));
    else resolve(msg.result);
  }
});
child.on("exit", (code) => {
  console.log(`agent exited (${code})`);
  for (const { reject } of pending.values()) reject(new Error("agent exited"));
  pending.clear();
});

function request(method, args = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ id, method, args })}\n`);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  console.log("launching (visible window; the user's own profile)…");
  const launched = await request("launch", {
    accountId: "repro",
    userDataDir: PROFILE,
    url: "https://www.instagram.com/",
  });
  console.log("launch:", JSON.stringify(launched));
  if (launched.looksRestricted) {
    console.log("SESSION RESTRICTED — cannot reproduce; close window, fix challenge, retry later");
    process.exit(0);
  }

  const members = [
    { profileId: "un:_dime_victor", username: "_dime_victor", action: "hideStory" },
    { profileId: "un:allannande", username: "allannande", action: "hideStory" },
    { profileId: "un:anniev_07", username: "anniev_07", action: "hideStory" },
  ];
  console.log("starting action run (expect already_done ×3, no clicks)…");
  await request("startActionRun", { accountId: "repro", items: members });

  const deadline = Date.now() + 10 * 60_000;
  let status;
  for (;;) {
    await sleep(2_000);
    status = await request("actionStatus", { accountId: "repro" });
    if (status.state !== "running") break;
    if (Date.now() > deadline) {
      console.log("repro timed out while running");
      break;
    }
  }
  console.log("FINAL:", JSON.stringify(status, null, 2));
  await request("closeAll", {}).catch(() => {});
} catch (error) {
  console.log("repro error:", error.message);
  await request("closeAll", {}).catch(() => {});
} finally {
  child.kill("SIGTERM");
}
