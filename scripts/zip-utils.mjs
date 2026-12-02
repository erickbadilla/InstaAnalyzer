#!/usr/bin/env bun
/**
 * Minimal ZIP reader/writer — no external `zip`/`unzip` dependency.
 *
 * Used by the executable build (scripts/build-executable.mjs) to pack each
 * artifact, and by the compatibility workflow (.github/workflows/compatibility.yml)
 * to unpack it in the smoke test — so neither step depends on a platform-specific
 * archive tool (`zip` is absent on windows-latest runners).
 *
 * CLI:
 *   bun scripts/zip-utils.mjs extract <zip> <destDir>
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

// ---- CRC32 (IEEE 802.3, reflected) -----------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fixed DOS date/time (2026-01-01 00:00) so artifacts are reproducible.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const VERSION_NEEDED = 20; // 2.0 — deflate, UTF-8 flag
const VERSION_MADE_BY = (3 << 8) | 20; // Unix, 2.0
const UTF8_FLAG = 0x0800;
const DEFLATE = 8;
const STORE = 0;

/**
 * Build a ZIP archive.
 * @param {Array<{ name: string, data: Buffer, mode?: number }>} files
 *   Entries — `name` is a relative path (no leading slash); `mode` is the
 *   Unix permission bits stored in the external attributes (default 0o644).
 * @returns {Buffer} the complete archive
 */
export function createZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, mode = 0o644 } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 6 });
    // Store (rather than deflate) when compression doesn't help.
    const method = compressed.length < data.length ? DEFLATE : STORE;
    const finalData = method === DEFLATE ? compressed : data;

    // Local file header + filename + data.
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(finalData.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBuf, finalData);

    // Central directory entry.
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION_MADE_BY, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(finalData.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(mode << 16, 38); // external attributes (unix mode)
    central.writeUInt32LE(offset, 42); // local header offset
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + finalData.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir disk
  eocd.writeUInt16LE(files.length, 8); // entries on this disk
  eocd.writeUInt16LE(files.length, 10); // total entries
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16); // central dir offset
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Extract a ZIP archive into `destDir`.
 * @param {string} zipPath
 * @param {string} destDir
 * @returns {Array<{ name: string, mode: number }>} the extracted entries
 */
export function extractZip(zipPath, destDir) {
  const buf = readFileSync(zipPath);

  // Locate the end-of-central-directory record (last 22 bytes + up to 64 KiB comment).
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`Not a ZIP file: no end-of-central-directory record in ${zipPath}`);

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const centralOffset = buf.readUInt32LE(eocd + 16);

  const destRoot = resolve(destDir);
  const extracted = [];
  let pos = centralOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error(`Bad central directory entry at offset ${pos}`);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    // Reject absolute paths and traversal — this is a local smoke test, but be safe.
    const dest = resolve(destRoot, name);
    if (!dest.startsWith(destRoot + sep) && dest !== destRoot) {
      throw new Error(`Refusing to extract entry outside ${destRoot}: ${name}`);
    }

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Bad local header at offset ${localOffset}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressedData = buf.subarray(dataStart, dataStart + compressedSize);
    const data = method === DEFLATE ? inflateRawSync(compressedData) : compressedData;
    if (data.length !== uncompressedSize) throw new Error(`Size mismatch for ${name}: expected ${uncompressedSize}, got ${data.length}`);
    if (crc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);

    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    const mode = (externalAttrs >>> 16) & 0o7777;
    if (mode > 0) {
      try { chmodSync(dest, mode); } catch { /* Windows: best-effort */ }
    }
    extracted.push({ name, mode });

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return extracted;
}

// ---- CLI -------------------------------------------------------------------
if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "extract" && rest.length === 2) {
    const [zipPath, destDir] = rest;
    const extracted = extractZip(resolve(zipPath), resolve(destDir));
    for (const { name } of extracted) console.log(`  ${name}`);
  } else {
    console.error("Usage: bun scripts/zip-utils.mjs extract <zip> <destDir>");
    process.exit(2);
  }
}
