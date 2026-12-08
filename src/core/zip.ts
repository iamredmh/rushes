// §46.7: just enough zip for a kit, on Node's own zlib so Rushes takes no dependency for it. Writes deflated entries with a
// central directory; reads them back with the limits a file from someone else needs: names that stay inside the archive,
// no links, a cap on entries and on what they unpack to (checked against the declared sizes before inflating, and again
// while inflating), and every entry's CRC checked.
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { RushesError } from "./errors.js";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  entries: number;
  entryBytes: number;
  totalBytes: number;
}

export const ZIP_LIMITS: ZipLimits = { entries: 2000, entryBytes: 200 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 };

const bad = (why: string) => new RushesError(`That isn't a kit Rushes can open: ${why}.`, 400, "invalid_kit");

/** A name an entry may have: forward slashes, no empty, "." or ".." parts, not absolute, no drive or backslash. */
export function safeEntryName(name: string): boolean {
  if (!name || name.length > 400 || name.startsWith("/") || /[\\:\0]/.test(name)) return false;
  return name.split("/").every((p) => p !== "" && p !== "." && p !== "..");
}

/** A zip of the entries, each deflated (stored when deflating doesn't help). Times are fixed, so the same input makes the same bytes. */
export function writeZip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
  for (const e of entries) {
    if (!safeEntryName(e.name)) throw new RushesError(`"${e.name}" can't go in a kit.`, 400, "invalid");
    const name = Buffer.from(e.name, "utf8");
    const deflated = deflateRawSync(e.data, { level: 9 });
    const store = deflated.length >= e.data.length;
    const body = store ? e.data : deflated;
    const crc = crc32(e.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0o100644 * 0x10000, 38); // a plain file, never a link
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The entries of a zip, checked. Folders are skipped; a link, an unsafe name, a repeat name or anything over the limits is refused. */
export function readZip(buf: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad("it isn't a zip");
  const count = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirAt = buf.readUInt32LE(eocd + 16);
  if (count > limits.entries) throw bad(`it holds more than ${limits.entries} files`);
  if (dirAt + dirSize > eocd) throw bad("its index is damaged");
  const out: ZipEntry[] = [];
  const names = new Set<string>();
  let total = 0;
  let p = dirAt;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad("its index is damaged");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const packed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16;
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if ((mode & 0o170000) === 0o120000) throw bad(`"${name}" is a link`);
    if (flags & 0x1) throw bad(`"${name}" is encrypted`);
    if (!safeEntryName(name)) throw bad(`"${name}" would land outside the kit`);
    if (names.has(name)) throw bad(`"${name}" is in it twice`);
    names.add(name);
    if (size > limits.entryBytes) throw bad(`"${name}" is too big`);
    total += size;
    if (total > limits.totalBytes) throw bad("it unpacks to more than Rushes will take");
    if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw bad(`"${name}" is damaged`);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const body = buf.subarray(start, start + packed);
    if (body.length !== packed) throw bad(`"${name}" is cut short`);
    let data: Buffer;
    if (method === 0) data = Buffer.from(body);
    else if (method === 8) {
      try {
        data = inflateRawSync(body, { maxOutputLength: Math.max(1, size) });
      } catch {
        throw bad(`"${name}" won't unpack`);
      }
    } else throw bad(`"${name}" is packed a way Rushes doesn't read`);
    if (data.length !== size || (crc32(data) >>> 0) !== crc) throw bad(`"${name}" doesn't match its checksum`);
    out.push({ name, data });
  }
  return out;
}
