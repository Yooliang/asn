import { assert, assertEquals } from "jsr:@std/assert@1";
import { liveSecondsOf, parseAsnPresence, parseNodeCaps, pollUpdate, PSM_MAX, writePresence } from "./asn_presence.ts";

const ok = { window_name: "H-ASN", version: "0.1.13", status: "online" as const };

Deno.test("parseAsnPresence：合法內容；個人訊息可省略、空白當沒有、去頭尾空白", () => {
  assertEquals(parseAsnPresence(ok), { ...ok, psm: null, platform: null, foreground: null });
  assertEquals(parseAsnPresence({ ...ok, psm: "  聽歌中  " }), { ...ok, psm: "聽歌中", platform: null, foreground: null });
  assertEquals(parseAsnPresence({ ...ok, psm: "   " }), { ...ok, psm: null, platform: null, foreground: null });
  assertEquals(parseAsnPresence({ ...ok, psm: null, platform: null, foreground: null }), { ...ok, psm: null, platform: null, foreground: null });
  assertEquals(parseAsnPresence({ ...ok, window_name: "  小希  " })?.window_name, "小希");
});

Deno.test("parseAsnPresence：平台是選填；只收固定幾個值，其餘當沒帶（不拒絕整筆回報）", () => {
  for (const p of ["windows", "macos", "linux", "android", "ios"]) assertEquals(parseAsnPresence({ ...ok, platform: p })?.platform, p);
  for (const p of ["Android", "tablet", "", " android", null, 5, {}]) {
    const r = parseAsnPresence({ ...ok, platform: p });
    assertEquals(r?.platform, null, String(p));
    assertEquals(r?.version, ok.version, "其餘欄位照常");
  }
  assertEquals(parseAsnPresence(ok)?.platform, null);
});

Deno.test("parseAsnPresence：版本格式", () => {
  for (const v of ["0.1.13", "10.20.300", "1.2.3-beta.1"]) assertEquals(parseAsnPresence({ ...ok, version: v })?.version, v);
  for (const v of ["", "1", "1.2", "v1.2.3", "1.2.3.4", "1.2.x", "1.2.3-", "1.2.3 ", "12345.1.1", "1.2.3-a_b", "1.2.3\n", 123, null]) {
    assertEquals(parseAsnPresence({ ...ok, version: v }), null, String(v));
  }
});

Deno.test("parseAsnPresence：狀態白名單（offline 是關閉時的最後一次回報）", () => {
  for (const s of ["online", "away", "busy", "offline"]) assertEquals(parseAsnPresence({ ...ok, status: s })?.status, s);
  for (const s of ["Online", "idle", "", " online", null, 1]) assertEquals(parseAsnPresence({ ...ok, status: s }), null, String(s));
});

Deno.test("parseAsnPresence：長度與控制字元", () => {
  assertEquals(parseAsnPresence({ ...ok, window_name: "" }), null);
  assertEquals(parseAsnPresence({ ...ok, window_name: "字".repeat(41) }), null);
  assertEquals(parseAsnPresence({ ...ok, window_name: "a\nb" }), null);
  assertEquals(parseAsnPresence({ ...ok, psm: "字".repeat(PSM_MAX) })?.psm, "字".repeat(PSM_MAX));
  assertEquals(parseAsnPresence({ ...ok, psm: "字".repeat(PSM_MAX + 1) }), null);
  assertEquals(parseAsnPresence({ ...ok, psm: "a\u0007b" }), null);
  assertEquals(parseAsnPresence({ ...ok, psm: 5 }), null);
});

Deno.test("parseAsnPresence：不是物件一律拒絕；多出來的欄位（node）被丟掉", () => {
  for (const b of [null, undefined, "x", 1]) assertEquals(parseAsnPresence(b), null);
  assertEquals(Object.keys(parseAsnPresence({ ...ok, node: "別人" })!).sort(), ["foreground", "platform", "psm", "status", "version", "window_name"]);
});

Deno.test("relay/index.ts：presence 帶的平台只改金鑰所屬節點的 platform（用專用函式，不碰機器橋的 launch_closed_reason），且排在取走安裝請求之前", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const set = src.indexOf('asn_relay_set_node_platform", { p_node: me.id, p_platform: p.platform }');
  const poll = src.indexOf('asn_relay_setup_poll"');
  assert(set > 0 && poll > set, "先記平台，再問有沒有安裝請求（手機才擋得住）");
});

Deno.test("relay/index.ts：asn_presence 動作排在金鑰驗證之後，節點代號取自金鑰（me.id），不收 body 的節點", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const auth = src.indexOf("const me = nodes[0]");
  const act = src.indexOf('action === "asn_presence"');
  if (auth < 0 || act < auth) throw new Error("asn_presence 必須在金鑰驗證（const me）之後");
  const block = src.slice(act, src.indexOf('action === "leave"'));
  if (!block.includes("p_node: me.id") || /\bb\??\.(node|id)\b/.test(block)) throw new Error("asn_presence 只能寫 me.id 這一列");
});

Deno.test("parseAsnPresence：foreground 只收 true／false，其餘當沒帶（null，後台視同前景）", () => {
  assertEquals(parseAsnPresence({ ...ok, foreground: true })?.foreground, true);
  assertEquals(parseAsnPresence({ ...ok, foreground: false })?.foreground, false);
  for (const f of ["true", "false", 1, 0, null, {}, []]) {
    const r = parseAsnPresence({ ...ok, foreground: f });
    assertEquals(r?.foreground, null, String(f));
    assertEquals(r?.version, ok.version, "其餘欄位照常");
  }
  assertEquals(parseAsnPresence(ok)?.foreground, null);
});

const argsOf = async (p: Parameters<typeof writePresence>[2], web: boolean) => {
  const seen: Record<string, unknown>[] = [];
  await writePresence((_fn, args) => { seen.push(args); return Promise.resolve({ data: { ok: true }, error: null }); }, "n1", p, web);
  return seen[0];
};

Deno.test("relay asn_presence 動作：電腦版走寫在線的出口，把 foreground 傳給資料庫函式（p_foreground）", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes("await writePresence(async (fn, args) => await db.rpc(fn, args), me.id, p, false)"), "電腦版在線回報要走 writePresence");
  assertEquals((await argsOf(parseAsnPresence({ ...ok, foreground: true })!, false)).p_foreground, true);
  assertEquals((await argsOf(parseAsnPresence({ ...ok, foreground: false })!, false)).p_foreground, false);
});

Deno.test("parseAsnPresence：雲端代理的種類與更新狀態只收白名單，其餘當沒帶（不拒絕整筆）", () => {
  for (const k of ["cloud-agent-node", "cloud-agent-python", "muse", "headless"]) assertEquals(parseAsnPresence({ ...ok, kind: k })?.kind, k);
  for (const s of ["current", "available", "failed"]) assertEquals(parseAsnPresence({ ...ok, update_state: s })?.update_state, s);
  for (const bad of ["", "Muse", "desktop", " muse", null, 5, {}, []]) {
    const r = parseAsnPresence({ ...ok, kind: bad, update_state: bad });
    assertEquals(r?.version, ok.version, "其餘欄位照常");
    assert(r !== null && !("kind" in r) && !("update_state" in r), String(bad));
  }
  assertEquals(parseAsnPresence(ok), { ...ok, psm: null, platform: null, foreground: null });
});

Deno.test("parseNodeCaps：舊版回報的 room_perm 照收不記，其餘鍵照常（#6852）", () => {
  assertEquals(parseNodeCaps({ room_perm: 1 }), null);
  assertEquals(parseNodeCaps({ room_perm: 1, dm_sync: 1 }), { dm_sync: 1 });
  assertEquals(parseNodeCaps({ login_phone: 1, login_grok: 1, login_minimax: 1 }), { login_phone: 1, login_grok: 1, login_minimax: 1 });
  assertEquals(parseNodeCaps({ codex_no_login: 1 }), { codex_no_login: 1 });
});

Deno.test("parseNodeCaps：雲端代理的 cloud_presence 收得進來", () => {
  assertEquals(parseNodeCaps({ cloud_presence: 1 }), { cloud_presence: 1 });
  assertEquals(parseNodeCaps({ cloud_presence: 0 }), null);
  assertEquals(parseNodeCaps({ cloud_presence: 1, nope: 1 }), { cloud_presence: 1 });
});

Deno.test("relay asn_presence 動作：電腦版把 kind 與 update_state 傳給資料庫函式；網頁版一律不帶", async () => {
  const p = parseAsnPresence({ ...ok, kind: "muse", update_state: "available" })!;
  const app = await argsOf(p, false);
  assertEquals([app.p_kind, app.p_update_state], ["muse", "available"]);
  const web = await argsOf(p, true);
  assertEquals([web.p_kind, web.p_update_state], [null, null]);
});

Deno.test("#8683 在線回報帶 again 才留；更新要求再給一次時連同那一筆的編號交給電腦，問不到只當沒有", async () => {
  const base = { window_name: "W-ASN", version: "0.4.20", status: "online" };
  assertEquals(parseAsnPresence({ ...base, again: true })?.again, true);
  for (const again of [false, "true", 1, null]) assertEquals("again" in parseAsnPresence({ ...base, again })!, false);
  const seen: Record<string, unknown>[] = [];
  const answer = (data: unknown, error: unknown = null) => (_fn: string, args: Record<string, unknown>) => { seen.push(args); return Promise.resolve({ data, error }); };
  const request = { id: "17.5", again: true, taken_sec: 60 };
  assertEquals(await pollUpdate(answer({ requested: true, request }), "W", { version: "0.4.20", again: true }), { update_requested: true, update_request: request });
  assertEquals(await pollUpdate(answer({ requested: true }), "W", { version: "0.4.20" }), { update_requested: true });
  assertEquals(await pollUpdate(answer({ requested: false }), "W", { version: "0.4.20" }), {});
  assertEquals(await pollUpdate(answer(null, { code: "XX000" }), "W", { version: "0.4.20", again: true }), {});
  assertEquals(seen.map((a) => "p_again" in a), [true, false, false, true]);
});

Deno.test("#8822 在線回報帶 next_within：只收 1～86400 的整數，其他當沒帶；沒帶時解析結果沒有這個鍵", () => {
  const base = { window_name: "ASN", version: "0.4.26", status: "online" };
  assertEquals(parseAsnPresence({ ...base, next_within: 600 })?.next_within, 600);
  for (const v of [0, -1, 1.5, "600", 86401, null, true]) assertEquals(parseAsnPresence({ ...base, next_within: v })?.next_within, undefined, String(v));
  assertEquals("next_within" in (parseAsnPresence(base) ?? {}), false);
});

Deno.test("#8822 寫在線：沒帶 next_within 參數逐字跟以前一樣、只打一次；帶了寫完再設有效期，回應帶後台接受的秒數", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = (reply: (fn: string) => { data: unknown; error: unknown }) => (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    return Promise.resolve(reply(fn));
  };
  const okAll = rpc((fn) => ({ data: fn === "asn_relay_presence_live" ? { ok: true, live_seconds: 600 } : { ok: true, bell_topics: [] }, error: null }));
  const p = parseAsnPresence({ window_name: "ASN", version: "0.4.26", status: "online", kind: "headless" })!;
  assertEquals(await writePresence(okAll, "n1", p, false), { data: { ok: true, bell_topics: [] }, error: null });
  assertEquals(calls.map(([fn]) => fn), ["asn_relay_asn_presence_set"]);
  const { p_node, p_version, p_status, p_psm, p_foreground, p_kind, p_update_state, ...rest } = calls[0][1];
  assertEquals({ p_node, p_version, p_status, p_psm, p_foreground, p_kind, p_update_state }, { p_node: "n1", p_version: "0.4.26", p_status: "online", p_psm: null, p_foreground: null, p_kind: "headless", p_update_state: null });
  assertEquals(Object.values(rest), ["ASN"]);
  calls.length = 0;
  const q = { ...p, next_within: 600 };
  assertEquals((await writePresence(okAll, "n1", q, true)).data, { ok: true, bell_topics: [], live_seconds: 600 });
  assertEquals(calls.map(([fn]) => fn), ["asn_relay_asn_presence_set", "asn_relay_presence_live"]);
  assertEquals(calls[1][1], { p_node: "n1", p_asn_window: "ASN", p_next_within: 600 });
  calls.length = 0;
  await writePresence(okAll, "n1", { ...q, status: "offline" }, false);
  await writePresence(rpc(() => ({ data: { error: "too_many" }, error: null })), "n1", q, false);
  await writePresence(rpc(() => ({ data: null, error: { code: "XX000" } })), "n1", q, false);
  assertEquals(calls.map(([fn]) => fn), ["asn_relay_asn_presence_set", "asn_relay_asn_presence_set", "asn_relay_asn_presence_set"], "離線、被擋、寫失敗都不設有效期");
});

Deno.test("#8822 寫在線：資料庫還沒有有效期函式、設有效期失敗、被拒、丟例外，在線照樣寫成、回應不帶秒數，各寫一行 log", async () => {
  const p = { ...parseAsnPresence({ window_name: "ASN", version: "0.4.26", status: "online" })!, next_within: 600 };
  const set = { data: { ok: true }, error: null };
  const logs: string[] = [];
  const ow = console.warn, oe = console.error;
  console.warn = (...a: unknown[]) => { logs.push(`warn ${a[0]}`); };
  console.error = (...a: unknown[]) => { logs.push(`error ${a[0]}`); };
  try {
    for (const live of [() => Promise.resolve({ data: null, error: { code: "PGRST202" } }), () => Promise.resolve({ data: null, error: { code: "XX000" } }), () => Promise.resolve({ data: { error: "not_found" }, error: null }), () => Promise.reject(new Error("net"))]) {
      const r = await writePresence((fn) => (fn === "asn_relay_presence_live" ? live() : Promise.resolve(set)), "n1", p, false);
      assertEquals(r, set);
    }
  } finally {
    console.warn = ow;
    console.error = oe;
  }
  assertEquals(logs.map((l) => l.split(" ")[0]), ["warn", "error", "error", "error"]);
  assertEquals(liveSecondsOf({ ok: true }), {});
  assertEquals(liveSecondsOf({ live_seconds: "600" }), {});
});

Deno.test("parseNodeCaps：residency 收 1（常駐）與 2（工作時才在），跟其他鍵一起帶（#7375）", () => {
  assertEquals(parseNodeCaps({ cloud_presence: 1, residency: 2 }), { cloud_presence: 1, residency: 2 });
  assertEquals(parseNodeCaps({ residency: 1 }), { residency: 1 });
  assertEquals(parseNodeCaps({ cloud_presence: 1, residency: "2" }), { cloud_presence: 1 });
});
