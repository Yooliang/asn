import { assertEquals, assertMatch, assertNotEquals } from "jsr:@std/assert@1";
import { CONSOLE_BODY_MAX, CONSOLE_REFUSED, handleConsole } from "./console_gate.ts";
import { checkImage, IMAGE_LARGE, IMAGE_SMALL, readPair } from "./explore_image.ts";

type Part = [string, number[] | Uint8Array];
const enc = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const le = (n: number, size: number) => Array.from({ length: size }, (_, i) => Math.floor(n / 256 ** i) % 256);
const b64 = (b: number[] | Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

const webp = (...parts: Part[]) => {
  const body = parts.flatMap(([id, d]) => [...enc(id), ...le(d.length, 4), ...d, ...(d.length % 2 ? [0] : [])]);
  return [...enc("RIFF"), ...le(body.length + 4, 4), ...enc("WEBP"), ...body];
};
const vp8 = (w: number, h: number, pad = 0): Part => ["VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(w, 2), ...le(h, 2), ...new Array(pad).fill(7)]];
const vp8l = (w: number, h: number): Part => ["VP8L", [0x2f, ...le((w - 1) + (h - 1) * 0x4000, 4)]];
const vp8x = (w: number, h: number, flags = 0): Part => ["VP8X", [flags, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)]];
const png = (w: number, h: number, extra: Part[] = []) => {
  const be = (n: number) => le(n, 4).reverse();
  const parts: Part[] = [["IHDR", [...be(w), ...be(h), 8, 2, 0, 0, 0]], ...extra, ["IDAT", [1, 2, 3]], ["IEND", []]];
  return [0x89, ...enc("PNG\r\n\x1a\n"), ...parts.flatMap(([id, d]) => [...be(d.length), ...enc(id), ...d, 0, 0, 0, 0])];
};
const problem = (b: number[], limit = IMAGE_LARGE) => { const r = checkImage(b64(b), limit); return "problem" in r ? r.problem : `${r.type} ${r.width}x${r.height}`; };

Deno.test("#7398 讀得出三種 webp 和 png 的大小", () => {
  assertEquals(problem(webp(vp8(1200, 800))), "webp 1200x800");
  assertEquals(problem(webp(vp8l(1200, 675))), "webp 1200x675");
  assertEquals(problem(webp(vp8x(900, 600), ["ALPH", [1, 2, 3]], vp8(900, 600, 5))), "webp 900x600");
  assertEquals(problem(png(480, 1200, [["sRGB", [0]]])), "png 480x1200");
});

Deno.test("#7398 太大、太寬、不是圖片、壞掉：各回各的原因", () => {
  assertEquals(problem(webp(vp8(1201, 10))), "image_too_wide");
  assertEquals(problem(webp(vp8(10, 481)), IMAGE_SMALL), "image_too_wide");
  assertEquals(problem(webp(vp8(1200, 800, IMAGE_LARGE.bytes))), "image_too_big");
  const good = webp(vp8(100, 100, 20));
  for (const b of [[], enc("<svg onload=alert(1)>"), enc("GIF89a......"), good.slice(0, -4), [...good, 1, 2], webp(["VP8 ", [1, 2, 3]]), webp(vp8x(10, 10)), webp(vp8x(5000, 10), vp8(100, 100)), webp(vp8(0, 5)), webp(["ANMF", [1, 2]], vp8(5, 5)), png(5, 5).slice(0, -12), [...png(5, 5), ...enc("<script>")], png(0, 5)])
    assertEquals(problem(b), "image_bad", b.slice(0, 20).join());
  for (const v of [null, 5, "", "不是 base64", "%%%%"]) assertEquals(checkImage(v, IMAGE_LARGE), { problem: "image_bad" });
});

Deno.test("#7398 照片裡的拍攝位置和其他附加資料，存之前拿掉，圖本身不動", () => {
  const kept = (b: number[]) => { const r = checkImage(b64(b), IMAGE_LARGE); return "problem" in r ? r.problem : Array.from(r.bytes); };
  const gps = enc("GPS 25.03");
  for (const id of ["EXIF", "XMP "]) assertEquals(kept(webp(vp8x(9, 9, 0x1c), [id, gps], vp8(9, 9), [id, gps])), webp(vp8x(9, 9, 0x10), vp8(9, 9)));
  for (const id of ["eXIf", "tEXt", "iTXt", "zTXt", "iDOT"]) assertEquals(kept(png(9, 9, [[id, gps], ["sRGB", [0]]])), png(9, 9, [["sRGB", [0]]]), id);
  assertEquals(kept(webp(vp8(9, 9))), webp(vp8(9, 9)));
});

Deno.test("#7398 檔名由內容算出來：同一張一樣，換一張就不同；大小兩張要是同一張圖", async () => {
  const pair = async (large: number[], small: number[]) => await readPair({ large: b64(large), small: b64(small) });
  const a = await pair(webp(vp8(1200, 800)), webp(vp8(480, 320)));
  if ("problem" in a) throw new Error(a.problem);
  assertMatch(a.name, /^[0-9a-f]{24}\.webp$/);
  assertEquals(a.small_name, a.name.replace(".", "-s."));
  assertEquals(await pair(webp(vp8(1200, 800)), webp(vp8(480, 320))), a);
  const other = await pair(webp(vp8(1200, 800, 2)), webp(vp8(480, 320)));
  assertNotEquals("name" in other && other.name, a.name);
  assertEquals("problem" in await pair(webp(vp8(1200, 799)), webp(vp8(480, 320))), false);
  for (const [l, s] of [[webp(vp8(1200, 800)), webp(vp8(320, 480))], [webp(vp8(300, 200)), webp(vp8(480, 320))], [webp(vp8(1200, 800)), png(480, 320)]]) assertEquals(await pair(l, s), { problem: "image_pair" });
  assertEquals(await readPair(null), { problem: "image_bad" });
});

function rig(o: { actions?: string[]; put?: boolean } = {}) {
  const steps: string[] = [];
  const deps = {
    origins: ["https://console.example.com"],
    verifyJwt: () => Promise.resolve({ id: "11111111-1111-4111-8111-111111111111", email: null, name: null }),
    putImage: (name: string, bytes: Uint8Array, mime: string) => { steps.push(`put ${name.slice(24)} ${bytes.length} ${mime}`); return Promise.resolve(o.put ?? true); },
    rpc: (_: string, args: Record<string, unknown>) => {
      steps.push(String(args.p_action));
      return Promise.resolve({ data: args.p_action === "me" ? (o.actions ? { ok: true, result: { roles: ["x"], actions: o.actions } } : { error: "no_permission" }) : { ok: true, result: { image: "x" } }, error: null });
    },
  };
  const send = async (args: unknown) => {
    const res = await handleConsole(deps, new Request("https://x.test/relay?action=console", { method: "POST", headers: { origin: deps.origins[0], "x-asn-user": "Bearer good-token-0123456789abcdef" }, body: JSON.stringify({ do: "explore_image_add", args }) }));
    return [res.status, await res.json()];
  };
  return { steps, send };
}
const GOOD = { large: b64(webp(vp8(1200, 800))), small: b64(webp(vp8(480, 320))) };

Deno.test("#7398 先查角色才看圖、才存檔，存好才留紀錄；沒有角色的人傳什麼都是同一句", async () => {
  const ok = rig({ actions: ["me", "explore_image_add"] });
  assertEquals(await ok.send(GOOD), [200, { ok: true, result: { image: "x" } }]);
  assertEquals(ok.steps, ["me", "put .webp 30 image/webp", "put -s.webp 30 image/webp", "explore_image_add"]);
  for (const actions of [undefined, ["me"]]) for (const args of [GOOD, { large: "壞的" }]) {
    const r = rig({ actions });
    assertEquals(await r.send(args), [403, CONSOLE_REFUSED]);
    assertEquals(r.steps, ["me"]);
  }
});

Deno.test("#7398 圖不行、存不進去：說原因，不留紀錄；兩張都頂到上限也送得進來", async () => {
  const r = rig({ actions: ["explore_image_add"] });
  assertEquals(await r.send({ large: b64(enc("hello")) }), [400, { error: "image_bad" }]);
  assertEquals(r.steps, ["me"]);
  const full = rig({ actions: ["explore_image_add"], put: false });
  assertEquals(await full.send(GOOD), [500, { error: "image_not_saved" }]);
  assertEquals(full.steps.includes("explore_image_add"), false);
  assertEquals((IMAGE_LARGE.bytes + IMAGE_SMALL.bytes) * 4 / 3 * 2 < CONSOLE_BODY_MAX, true);
});
