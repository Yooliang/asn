import { assert, assertEquals } from "jsr:@std/assert@1";
import { MAX_EXCLUDE, parseExclude, parseExcludeIds, parseExcludePartners, readNodeInbox } from "./inbox_exclude.ts";

Deno.test("parseExclude：逗號分隔、去重、略過不合格；沒帶或全不合格＝null", () => {
  assertEquals(parseExclude("H-ASN,H-ASN舊名"), ["H-ASN", "H-ASN舊名"]);
  assertEquals(parseExclude("甲,甲,乙"), ["甲", "乙"]);
  assertEquals(parseExclude(",,"), null);
  assertEquals(parseExclude(""), null);
  assertEquals(parseExclude(null), null);
  assertEquals(parseExclude("甲, 乙"), ["甲"], "頭尾有空白的名字不合格");
  assertEquals(parseExclude("a\nb,乙"), ["乙"], "含控制字元略過");
  assertEquals(parseExclude("x".repeat(101)), null);
  const many = Array.from({ length: 80 }, (_, i) => `n${i}`).join(",");
  assertEquals(parseExclude(many)?.length, MAX_EXCLUDE);
});

Deno.test("readNodeInbox：沒帶 exclude 只傳 p_node（舊呼叫逐字不變）；帶了才多傳 p_exclude_agents", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve({ data: [], error: null });
  };
  await readNodeInbox(rpc, "H", null);
  await readNodeInbox(rpc, "H", "");
  await readNodeInbox(rpc, "H", "H-ASN,舊名");
  assertEquals(calls, [{ p_node: "H" }, { p_node: "H" }, { p_node: "H", p_exclude_agents: ["H-ASN", "舊名"] }]);
});

Deno.test("readNodeInbox：migration 還沒套（帶參數呼叫出錯）時退回不帶參數的舊讀法", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve("p_exclude_agents" in args ? { data: null, error: { message: "no function" } } : { data: [{ id: "1" }], error: null });
  };
  const r = await readNodeInbox(rpc, "H", "H-ASN");
  assertEquals(r.data, [{ id: "1" }]);
  assertEquals(calls.length, 2);
  assert(!("p_exclude_agents" in calls[1]));
});

Deno.test("readNodeInbox：rpc 回的是只有 then 的物件（db.rpc 就是這種）也能傳進來、拿得到結果（#2197）", async () => {
  // 刻意不是 Promise：沒有 catch／finally。InboxRpc 若改回要 Promise，這一條型別檢查就不過
  const rpc = (_fn: string, _args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> => ({
    then: (ok, bad) => Promise.resolve({ data: [{ id: "1" }], error: null }).then(ok, bad),
  });
  assertEquals((await readNodeInbox(rpc, "H", "H-ASN")).data, [{ id: "1" }]);
});

Deno.test("relay/index.ts：沒帶 agent 的 inbox 走 readNodeInbox 並傳三個排除參數；舊的直接呼叫已不存在", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes('const more = { partners: url.searchParams.get("exclude_partners"), ids: url.searchParams.get("exclude_ids") };'));
  assert(src.includes('readNodeInbox((fn, args) => db.rpc(fn, args), me.id, url.searchParams.get("exclude"), more)'));
  assert(!src.includes('db.rpc("asn_relay_inbox", { p_node: me.id })'));
});

const pid = (n: number) => `p_${String(n).padStart(20, "0")}`;
const mid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
function recorder() {
  const calls: Record<string, unknown>[] = [];
  const rpc = (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve({ data: [], error: null });
  };
  return { calls, rpc };
}

Deno.test("parseExcludePartners：只收夥伴編號格式、去重、其餘略過；沒帶或全不合格＝null；超過上限只取前面的", () => {
  assertEquals(parseExcludePartners(`${pid(1)},${pid(2)},${pid(1)}`), [pid(1), pid(2)]);
  assertEquals(parseExcludePartners(`t_${"0".repeat(20)},${pid(3)},p_123,, ${pid(4)},${pid(5).toUpperCase()}`), [pid(3)]);
  for (const raw of [null, undefined, "", ",", "p_zz"]) assertEquals(parseExcludePartners(raw), null);
  const many = Array.from({ length: MAX_EXCLUDE + 5 }, (_, i) => pid(i));
  assertEquals(parseExcludePartners(many.join(",")), many.slice(0, MAX_EXCLUDE));
});

Deno.test("parseExcludeIds：只收信件編號格式、去重、其餘略過；沒帶或全不合格＝null；超過上限只取前面的", () => {
  assertEquals(parseExcludeIds(`${mid(1)},x,${mid(1)},,${mid(2)}, ${mid(3)}`), [mid(1), mid(2)]);
  for (const raw of [null, undefined, "", "123", pid(1)]) assertEquals(parseExcludeIds(raw), null);
  const many = Array.from({ length: MAX_EXCLUDE + 5 }, (_, i) => mid(i));
  assertEquals(parseExcludeIds(many.join(",")), many.slice(0, MAX_EXCLUDE));
});

Deno.test("readNodeInbox：只多傳有帶且合格的清單；新的兩個參數都沒有合格的就和舊呼叫相同", async () => {
  const { calls, rpc } = recorder();
  await readNodeInbox(rpc, "H", null, { partners: pid(1) });
  await readNodeInbox(rpc, "H", null, { ids: mid(1) });
  await readNodeInbox(rpc, "H", "H-ASN", { partners: `壞的,${pid(2)}`, ids: mid(2) });
  await readNodeInbox(rpc, "H", null, { partners: "壞的", ids: "壞的" });
  await readNodeInbox(rpc, "H", "H-ASN", { partners: null, ids: null });
  assertEquals(calls, [
    { p_node: "H", p_exclude_partners: [pid(1)] },
    { p_node: "H", p_exclude_ids: [mid(1)] },
    { p_node: "H", p_exclude_agents: ["H-ASN"], p_exclude_partners: [pid(2)], p_exclude_ids: [mid(2)] },
    { p_node: "H" },
    { p_node: "H", p_exclude_agents: ["H-ASN"] },
  ]);
});

Deno.test("readNodeInbox：資料庫還沒有新參數時（呼叫出錯）退回只帶節點的讀法", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve(Object.keys(args).length > 1 ? { data: null, error: { message: "no function" } } : { data: [{ id: "1" }], error: null });
  };
  const r = await readNodeInbox(rpc, "H", null, { partners: pid(1), ids: mid(1) });
  assertEquals(r, { data: [{ id: "1" }], error: null });
  assertEquals(calls[1], { p_node: "H" });
  assertEquals(calls.length, 2);
});

Deno.test("migration 20261023020000：舊的單參數版拿掉、新版選填、null 與沒指定收件人的信保留、只授權 service_role、其餘與上一版逐字相同", async () => {
  const sql = (await Deno.readTextFile(new URL("../../migrations/20261023020000_inbox_exclude_agents.sql", import.meta.url))).replace(/\r\n/g, "\n");
  assert(sql.includes("drop function if exists public.irori_relay_inbox(text);"));
  assert(sql.includes("create or replace function public.irori_relay_inbox(p_node text, p_exclude_agents text[] default null::text[])"));
  assert(sql.includes("(p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))"));
  assert(sql.includes("grant execute on function public.irori_relay_inbox(text, text[]) to service_role;"));
  assert(!/grant execute[^;]*to (anon|authenticated|public)/.test(sql));
  const prev = (await Deno.readTextFile(new URL("../../migrations/20261022090000_owner_sender_display.sql", import.meta.url))).replace(/\r\n/g, "\n");
  const body = (t: string, head: string) => t.slice(t.indexOf(head), t.indexOf("$function$;", t.indexOf(head)));
  const wherePrev = "    where m.to_node = p_node and m.acked_at is null\n";
  const a = body(prev, "create or replace function public.irori_relay_inbox(p_node text)").replace("(p_node text)\n", "\n").replace(wherePrev, "");
  const b = body(sql, "create or replace function public.irori_relay_inbox(p_node text, p_exclude_agents")
    .replace("(p_node text, p_exclude_agents text[] default null::text[])\n", "\n")
    .replace(wherePrev + "      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))\n", "");
  assertEquals(b, a);
});
