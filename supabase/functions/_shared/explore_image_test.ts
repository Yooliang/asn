import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { CONSOLE_BODY_MAX, CONSOLE_REFUSED, handleConsole } from "./console_gate.ts";
import { checkExploreImage, EXPLORE_IMAGE_ADD, EXPLORE_IMAGE_DIR, EXPLORE_IMAGE_MAX_BYTES, exploreImageAdd, exploreImageName } from "./explore_image.ts";

const CARD = "UklGRi4AAABXRUJQVlA4TCIAAAAvV8JjAAdQvCIXpf8BAUnS//2BEf3P+M9//vOf//zn/zUB";
const OTHER = "UklGRjIAAABXRUJQVlA4TCUAAAAvV8JjAAdQgVQIIAAKmv7HEJAk/d8fGNH/jP/85z//+c9//l8TAA==";
const WIDE = "UklGRjwAAABXRUJQVlA4TC8AAAAvr8R3AAdQvFIUpf8BAUnS//9kRP8z/vOf//znP//5z3/+85///Oc///nPf/7/FAA=";
const GPS = "UklGRsgAAABXRUJQVlA4WAoAAAAIAAAAVwIAjwEAVlA4TCIAAAAvV8JjAAdQvCIXpf8BAUnS//2BEf3P+M9//vOf//zn/zUBRVhJRoAAAABNTQAqAAAACAABiCUABAAAAAEAAAAaAAAAAAAEAAEAAgAAAAJOAAAAAAIABQAAAAMAAABQAAMAAgAAAAJFAAAAAAQABQAAAAMAAABoAAAAAAAAABkAAAABAAAAAgAAAAEAAAADAAAAAQAAAHkAAAABAAAAHgAAAAEAAAABAAAAAQ==";
const XMP = "UklGRm4AAABXRUJQVlA4WAoAAAAEAAAAVwIAjwEAVlA4TCIAAAAvV8JjAAdQvCIXpf8BAUnS//2BEf3P+M9//vOf//zn/zUBWE1QICUAAAA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIi8+AA==";
const SMALL = "UklGRiQAAABXRUJQVlA4TBgAAAAvP8ExAAdQvCIXpf8BAEX6/58i+p/6/2c=";
const ANIM = "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAVwIAjwEAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAFcCAI8BAAAAAAJWUDhMEQAAAC9XwmMAB1C8Ihel/4GI6H8AAEFOTUYmAAAAAAAAAAAAVwIAjwEAAAAAAFZQOEwOAAAAL1fCYwAHEBH9D0RE/wM=";
const LOSSY = "UklGRvABAABXRUJQVlA4IOQBAABQNgCdASpYApABP83m8XO/uDOsoAgD8DmJaW7hd2EbQAnsA99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJx/AAD+ZP+kulyG/6rIfWAGWFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ALPHA = "UklGRiYCAABXRUJQVlA4WAoAAAAQAAAAVwIAjwEAQUxQSBsAAAABB1CtiAgISJL+7w+M6H/Gf/7zn//85z//rwkAVlA4IOQBAABQNgCdASpYApABP83m8XO/uDOsoAgD8DmJaW7hd2EbQAnsA99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJx/AAD+ZP+kulyG/6rIfWAGWFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAASklEQVR4nO3OQQ3AIAAAMUDNJCIRWfOwx5ElrYLOs5/xN+t24AvpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuvICTSwBuAbelbkAAAAASUVORK5CYII=";
const JPG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////";

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const b64Of = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));
const errorOf = (v: unknown) => {
  const c = checkExploreImage(v);
  return c.ok ? null : c.error;
};

const USER = "11111111-1111-4111-8111-111111111111", ORIGIN = "https://console.example.com", TOKEN = "good-token-0123456789abcdef";

function rig(o: { actions?: string[]; put?: boolean; unused?: string[]; record?: unknown } = {}) {
  const order: string[] = [];
  const files = new Map<string, Uint8Array>();
  const removed: string[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    order.push(fn === "asn_relay_console" ? `do:${args.p_action}` : fn);
    if (fn === "asn_relay_explore_images_unused") return Promise.resolve({ data: o.unused ?? [], error: null });
    if (args.p_action === "me") return Promise.resolve({ data: o.actions ? { ok: true, result: { roles: ["owner"], actions: o.actions } } : { error: "no_permission" }, error: null });
    const image = EXPLORE_IMAGE_DIR + (args.p_args as { name: string }).name;
    return Promise.resolve({ data: o.record ?? { ok: true, result: { image } }, error: null });
  };
  const storage = {
    put: (name: string, bytes: Uint8Array) => {
      order.push("put");
      if (o.put === false) return Promise.resolve(false);
      files.set(name, bytes);
      return Promise.resolve(true);
    },
    remove: (names: string[]) => {
      order.push("remove");
      removed.push(...names);
      return Promise.resolve(true);
    },
  };
  const deps = { origins: [ORIGIN], verifyJwt: (t: string) => Promise.resolve(t === TOKEN ? { id: USER, email: null, name: null } : null), rpc, before: { [EXPLORE_IMAGE_ADD]: exploreImageAdd({ rpc, storage }) } };
  const send = async (data: unknown, token = TOKEN) => {
    const res = await handleConsole(deps, new Request("https://x.test/relay?action=console", { method: "POST", headers: { origin: ORIGIN, "x-asn-user": "Bearer " + token }, body: JSON.stringify({ do: EXPLORE_IMAGE_ADD, args: { data } }) }));
    return { status: res.status, body: await res.json() };
  };
  return { order, files, removed, send };
}

Deno.test("#7398 兩種固定大小的 webp 都收，有損、無損、透明的都認得", () => {
  for (const [k, v] of Object.entries({ CARD, WIDE, LOSSY, ALPHA })) assertEquals(errorOf(v), null, k);
});

Deno.test("#7398 不是圖片、別的格式、會動的、截斷的、後面多塞東西的：擋下並說原因", () => {
  const cut = bytesOf(LOSSY).slice(0, 300), extra = new Uint8Array([...bytesOf(CARD), 1, 2, 3, 4]);
  const patched = bytesOf(LOSSY).slice(0, 300);
  new DataView(patched.buffer).setUint32(4, 292, true);
  const twice = new Uint8Array([...bytesOf(CARD), ...bytesOf(CARD).subarray(12)]);
  new DataView(twice.buffer).setUint32(4, twice.length - 8, true);
  const short = bytesOf(CARD);
  new DataView(short.buffer).setUint32(4, 20, true);
  const lied = bytesOf(ALPHA);
  lied[24] = 0;
  const bad = { undefined, null: null, number: 1, empty: "", text: "這不是圖片", b64text: btoa("hello world, not an image"), PNG, JPG, ANIM, head: b64Of(bytesOf(CARD).subarray(0, 12)), cut: b64Of(cut), extra: b64Of(extra), patched: b64Of(patched), twice: b64Of(twice), short: b64Of(short), lied: b64Of(lied) };
  for (const [k, v] of Object.entries(bad)) assertEquals(errorOf(v), "image_bad", k);
  assertEquals(errorOf(SMALL), "image_bad_size");
  assertEquals(errorOf(b64Of(new Uint8Array(EXPLORE_IMAGE_MAX_BYTES + 1))), "image_too_large");
  assertEquals(errorOf("A".repeat(400_000)), "image_too_large");
});

Deno.test("#7398 帶著位置（EXIF）或 XMP 的照片不存", async () => {
  for (const v of [GPS, XMP]) {
    const r = rig({ actions: [EXPLORE_IMAGE_ADD] });
    const out = await r.send(v);
    assertEquals([out.status, out.body.error, r.files.size], [400, "image_has_metadata", 0]);
    assert(out.body.message.includes("位置"));
  }
});

Deno.test("#7398 最大的檔剛好放得進後台入口的內文上限，也在儲存區上限以內", () => {
  const body = JSON.stringify({ do: EXPLORE_IMAGE_ADD, args: { data: b64Of(new Uint8Array(EXPLORE_IMAGE_MAX_BYTES)) } });
  assert(body.length < CONSOLE_BODY_MAX, String(body.length));
  assert(EXPLORE_IMAGE_MAX_BYTES <= 307200);
});

Deno.test("#7398 檔名用內容算：同一張圖同一個網址，換一張就是新網址，網址是 App 收的寫法", async () => {
  const [a, again, b] = [await exploreImageName(bytesOf(CARD)), await exploreImageName(bytesOf(CARD)), await exploreImageName(bytesOf(OTHER))];
  assertEquals(a, again);
  assertNotEquals(a, b);
  assert(/^[0-9a-f]{40}\.webp$/.test(a));
});

Deno.test("#7398 有權限的人上傳：先問權限、存檔、再記一筆，回網址；沒人用的舊圖順手清掉", async () => {
  const r = rig({ actions: ["me", EXPLORE_IMAGE_ADD], unused: ["old.webp"] });
  const out = await r.send(CARD);
  const name = await exploreImageName(bytesOf(CARD));
  assertEquals(out, { status: 200, body: { ok: true, result: { image: "/explore/img/" + name } } });
  assertEquals(r.order, ["do:me", "put", "do:explore_image_add", "asn_relay_explore_images_unused", "remove"]);
  assertEquals(r.files.get(name), bytesOf(CARD));
  assertEquals(r.removed, ["old.webp"]);
});

Deno.test("#7398 沒角色、角色不夠、沒登入：回同一句沒有權限，不檢查圖也不存", async () => {
  for (const [r, token] of [[rig(), TOKEN], [rig({ actions: ["me"] }), TOKEN], [rig({ actions: [EXPLORE_IMAGE_ADD] }), "bad-token-0123456789abcdef"]] as const) {
    assertEquals(await r.send("壞檔", token), { status: 403, body: CONSOLE_REFUSED });
    assertEquals(r.files.size, 0);
  }
});

Deno.test("#7398 存不進去：說清楚要重試，不留紀錄；記錄失敗就不回網址", async () => {
  const down = rig({ actions: [EXPLORE_IMAGE_ADD], put: false });
  const out = await down.send(CARD);
  assertEquals([out.status, out.body.error, down.order], [503, "storage_unavailable", ["do:me", "put"]]);
  assertEquals(await rig({ actions: [EXPLORE_IMAGE_ADD], record: { error: "image_missing" } }).send(CARD), { status: 400, body: { error: "image_missing" } });
});
