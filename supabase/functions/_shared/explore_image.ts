import { sha256Hex } from "./signal.ts";

export const IMAGE_LARGE = { bytes: 300 * 1024, side: 1200 };
export const IMAGE_SMALL = { bytes: 60 * 1024, side: 480 };
const NAME_CHARS = 24;

type Size = { width: number; height: number };
type Clean = Size & { bytes: Uint8Array };
type Checked = Clean & { type: "webp" | "png" };
type Bad = { problem: string };
export type ImagePair = { name: string; small_name: string; mime: string; files: { name: string; bytes: Uint8Array }[]; args: Record<string, unknown> };

const bad = (problem: string): Bad => ({ problem });
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const le = (b: Uint8Array, at: number, n: number) => Array.from({ length: n }, (_, i) => b[at + i] * 256 ** i).reduce((x, y) => x + y, 0);
const be32 = (b: Uint8Array, at: number) => b[at] * 0x1000000 + b[at + 1] * 0x10000 + b[at + 2] * 0x100 + b[at + 3];

const WEBP_PARTS = ["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP"];
const WEBP_META_FLAGS = 0x0c;
const PNG_PARTS = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs"];
const PNG_HEAD = "\x89PNG\r\n\x1a\n";

const join = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
};

function readWebp(b: Uint8Array): Clean | Bad {
  if (le(b, 4, 4) + 8 !== b.length) return bad("image_bad");
  let canvas: Size | null = null, frame: Size | null = null;
  const keep: Uint8Array[] = [];
  for (let i = 12; i < b.length;) {
    const id = ascii(b, i, 4), size = le(b, i + 4, 4), at = i + 8, end = at + size + (size % 2);
    if (at > b.length || end > b.length) return bad("image_bad");
    if (id !== "EXIF" && id !== "XMP ") {
      if (!WEBP_PARTS.includes(id)) return bad("image_bad");
      const part = b.slice(i, end);
      if (id === "VP8X") {
        canvas = size >= 10 ? { width: le(b, at + 4, 3) + 1, height: le(b, at + 7, 3) + 1 } : null;
        part[8] &= ~WEBP_META_FLAGS;
      }
      if (id === "VP8 " && size >= 10 && le(b, at + 3, 3) === 0x2a019d) frame = { width: le(b, at + 6, 2) & 0x3fff, height: le(b, at + 8, 2) & 0x3fff };
      if (id === "VP8L" && size >= 5 && b[at] === 0x2f) frame = { width: (le(b, at + 1, 4) & 0x3fff) + 1, height: ((le(b, at + 1, 4) >>> 14) & 0x3fff) + 1 };
      keep.push(part);
    }
    i = end;
  }
  if (!frame || (canvas && (canvas.width !== frame.width || canvas.height !== frame.height))) return bad("image_bad");
  const bytes = join([b.slice(0, 12), ...keep]);
  new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
  return { ...frame, bytes };
}

function readPng(b: Uint8Array): Clean | Bad {
  let size: Size | null = null, data = false, last = "";
  const keep = [b.slice(0, PNG_HEAD.length)];
  for (let i = PNG_HEAD.length; i < b.length;) {
    if (i + 12 > b.length || last === "IEND") return bad("image_bad");
    const n = be32(b, i), id = ascii(b, i + 4, 4), end = i + 12 + n;
    if (end > b.length || (id === "IHDR") !== (last === "") || !/^[A-Za-z]{4}$/.test(id)) return bad("image_bad");
    if (id === "IHDR") size = { width: be32(b, i + 8), height: be32(b, i + 12) };
    if (id === "IDAT") data = true;
    if (PNG_PARTS.includes(id)) keep.push(b.slice(i, end));
    last = id;
    i = end;
  }
  return size && data && last === "IEND" ? { ...size, bytes: join(keep) } : bad("image_bad");
}

export function checkImage(v: unknown, limit: { bytes: number; side: number }): Checked | Bad {
  if (typeof v !== "string" || !v) return bad("image_bad");
  if (v.length > Math.ceil(limit.bytes / 3) * 4) return bad("image_too_big");
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(v), (c) => c.charCodeAt(0)); } catch { return bad("image_bad"); }
  const type = ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP" ? "webp" : ascii(bytes, 0, 8) === PNG_HEAD ? "png" : null;
  if (!type) return bad("image_bad");
  if (bytes.length > limit.bytes) return bad("image_too_big");
  const clean = type === "webp" ? readWebp(bytes) : readPng(bytes);
  if ("problem" in clean) return clean;
  if (clean.width < 1 || clean.height < 1) return bad("image_bad");
  return Math.max(clean.width, clean.height) > limit.side ? bad("image_too_wide") : { ...clean, type };
}

export async function readPair(args: unknown): Promise<ImagePair | Bad> {
  const a = (args ?? {}) as { large?: unknown; small?: unknown };
  const large = checkImage(a.large, IMAGE_LARGE);
  if ("problem" in large) return large;
  const small = checkImage(a.small, IMAGE_SMALL);
  if ("problem" in small) return small;
  const drift = Math.abs(large.width * small.height - large.height * small.width);
  if (small.type !== large.type || small.width > large.width || drift > Math.max(large.width, large.height)) return bad("image_pair");
  const id = (await sha256Hex(Array.from(join([large.bytes, small.bytes]), (x) => String.fromCharCode(x)).join(""))).slice(0, NAME_CHARS);
  const name = `${id}.${large.type}`, small_name = `${id}-s.${large.type}`;
  return {
    name, small_name, mime: "image/" + large.type,
    files: [{ name, bytes: large.bytes }, { name: small_name, bytes: small.bytes }],
    args: { name, small_name, width: large.width, height: large.height, bytes: large.bytes.length, small_bytes: small.bytes.length },
  };
}
