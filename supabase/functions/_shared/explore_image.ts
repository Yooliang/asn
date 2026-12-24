import { isWebpBytes } from "./attachments.ts";
import { sha256Hex } from "./signal.ts";

export const EXPLORE_IMAGE_ADD = "explore_image_add";
export const EXPLORE_BUCKET = "explore";
export const EXPLORE_IMAGE_DIR = "/explore/img/";
export const EXPLORE_IMAGE_MAX_BYTES = 140 * 1024;
export const EXPLORE_IMAGE_SIZES: readonly (readonly [number, number])[] = [[1200, 480], [600, 400]];

type Reply = { status: number; body: unknown };
type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
export type ExploreStorage = { put: (name: string, bytes: Uint8Array) => Promise<boolean>; remove: (names: string[]) => Promise<boolean> };
type Checked = { ok: true; bytes: Uint8Array } | { ok: false; error: keyof typeof WHY };

const WHY = {
  image_bad: "這個檔不是圖片，或是檔案壞了",
  image_too_large: `圖片太大，縮小後要在 ${EXPLORE_IMAGE_MAX_BYTES / 1024} KB 以內`,
  image_bad_size: `圖片的長寬不對，只收 ${EXPLORE_IMAGE_SIZES.map(([w, h]) => `${w}×${h}`).join("、")}`,
  image_has_metadata: "圖片裡還帶著拍攝資料（可能有位置），沒有存",
} as const;
const ALLOWED = ["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP"];
const META = ["EXIF", "XMP "];

function frameSize(id: string, d: Uint8Array): [number, number] | null {
  if (id === "VP8X" && d.length === 10) return [1 + d[4] + d[5] * 256 + d[6] * 65536, 1 + d[7] + d[8] * 256 + d[9] * 65536];
  if (id === "VP8 " && d.length > 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) return [(d[6] + d[7] * 256) & 0x3fff, (d[8] + d[9] * 256) & 0x3fff];
  if (id === "VP8L" && d.length > 5 && d[0] === 0x2f) return [1 + (d[1] | ((d[2] & 0x3f) << 8)), 1 + ((d[2] >> 6) | (d[3] << 2) | ((d[4] & 0x0f) << 10))];
  return null;
}

export function checkExploreImage(v: unknown): Checked {
  const bad = (error: keyof typeof WHY): Checked => ({ ok: false, error });
  if (typeof v !== "string" || !v) return bad("image_bad");
  if (v.length > Math.ceil(EXPLORE_IMAGE_MAX_BYTES / 3) * 4) return bad("image_too_large");
  let b: Uint8Array;
  try {
    b = Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  } catch {
    return bad("image_bad");
  }
  if (b.length > EXPLORE_IMAGE_MAX_BYTES) return bad("image_too_large");
  if (!isWebpBytes(b)) return bad("image_bad");
  const u32 = (i: number) => new DataView(b.buffer).getUint32(i, true);
  if (u32(4) + 8 !== b.length) return bad("image_bad");
  const sizes: [number, number][] = [];
  let pixels = 0, i = 12;
  while (i < b.length) {
    if (i + 8 > b.length) return bad("image_bad");
    const id = String.fromCharCode(...b.subarray(i, i + 4)), size = u32(i + 4), end = i + 8 + size + (size % 2);
    if (META.includes(id.toUpperCase())) return bad("image_has_metadata");
    if (!ALLOWED.includes(id) || end > b.length) return bad("image_bad");
    if (id.startsWith("VP8")) {
      const s = frameSize(id, b.subarray(i + 8, i + 8 + size));
      if (!s) return bad("image_bad");
      sizes.push(s);
      if (id !== "VP8X") pixels++;
    }
    i = end;
  }
  if (pixels !== 1 || sizes.some(([w, h]) => w !== sizes[0][0] || h !== sizes[0][1])) return bad("image_bad");
  return EXPLORE_IMAGE_SIZES.some(([w, h]) => w === sizes[0][0] && h === sizes[0][1]) ? { ok: true, bytes: b } : bad("image_bad_size");
}

export async function exploreImageName(bytes: Uint8Array): Promise<string> {
  return (await sha256Hex(bytes)).slice(0, 40) + ".webp";
}

async function sweepUnused(deps: { rpc: Rpc; storage: ExploreStorage }): Promise<void> {
  const { data, error } = await deps.rpc("asn_relay_explore_images_unused", { p_limit: 20 });
  if (error) return console.error("explore_images_unused failed");
  const names = (Array.isArray(data) ? data : []).filter((n): n is string => typeof n === "string");
  if (names.length) await deps.storage.remove(names);
}

export function exploreImageAdd(deps: { rpc: Rpc; storage: ExploreStorage }) {
  return async (args: unknown, record: (args: unknown) => Promise<Reply>): Promise<Reply> => {
    const c = checkExploreImage((args as { data?: unknown } | null)?.data);
    if (!c.ok) return { status: 400, body: { error: c.error, message: WHY[c.error] } };
    const name = await exploreImageName(c.bytes);
    if (!await deps.storage.put(name, c.bytes)) return { status: 503, body: { error: "storage_unavailable", message: "圖片沒有存成功，請再試一次" } };
    const r = await record({ name });
    await sweepUnused(deps);
    return r;
  };
}
