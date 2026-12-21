import { describe, expect, test } from "bun:test";
import { Readable, Writable } from "node:stream";

import { confirm } from "../src/ui";

/**
 * The prompt helper is readline-based with injectable streams, so the tests
 * feed answers through a Readable and capture the question through a Writable
 * — no TTY, no stdin hijacking, hermetic.
 */
function promptStreams(answer: string): {
  input: Readable;
  output: Writable;
  written: () => string;
} {
  const input = Readable.from([`${answer}\n`]);
  const chunks: string[] = [];
  const output = new Writable({
    write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return { input, output, written: () => chunks.join("") };
}

describe("confirm", () => {
  test("'y' answers yes", async () => {
    const { input, output } = promptStreams("y");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(true);
  });

  test("'yes' answers yes", async () => {
    const { input, output } = promptStreams("yes");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(true);
  });

  test("'n' answers no", async () => {
    const { input, output } = promptStreams("n");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(false);
  });

  test("'no' answers no", async () => {
    const { input, output } = promptStreams("no");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(false);
  });

  test("empty input takes the default (yes)", async () => {
    const { input, output } = promptStreams("");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(true);
  });

  test("empty input takes the default (no)", async () => {
    const { input, output } = promptStreams("");
    await expect(confirm("Install Chromium now?", false, { input, output })).resolves.toBe(false);
  });

  test("an invalid answer is no", async () => {
    const { input, output } = promptStreams("maybe");
    await expect(confirm("Install Chromium now?", true, { input, output })).resolves.toBe(false);
  });

  test("the question and the default hint are written to the output stream", async () => {
    const { input, output, written } = promptStreams("y");
    await confirm("Install Chromium now?", true, { input, output });
    expect(written()).toContain("Install Chromium now?");
    expect(written()).toContain("Y/n");
  });

  test("a no-default prompt shows the y/N hint", async () => {
    const { input, output, written } = promptStreams("n");
    await confirm("Install Chromium now?", false, { input, output });
    expect(written()).toContain("y/N");
  });
});