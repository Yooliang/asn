import { assertEquals } from "jsr:@std/assert@1";
import type { RpcFn } from "./account_me.ts";
import { tipVersions, withMailTips, withRoomTips } from "./mail_tips.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const TIP = { v: 1, at: "2026-12-27T12:15:00Z", vendor: "auto", acts: [], status: [] };
type Call = [string, Record<string, unknown>];
const db = (answers: Record<string, unknown>, calls: Call[] = []): RpcFn => (fn, args) => {
  calls.push([fn, args]);
  const a = answers[fn];
  return a instanceof Error ? Promise.reject(a) : Promise.resolve({ data: a ?? null, error: null });
};

Deno.test("#1917 沒說要提示：不問資料庫，回應一字不變", async () => {
  const calls: Call[] = [];
  const body = { messages: [{ id: ID, body: "早安" }] };
  assertEquals(await withMailTips(db({}, calls), "N", body, {}), body);
  assertEquals(await withMailTips(db({}, calls), "N", body, { tips: "0", tip_texts: "1" }), body);
  assertEquals(await withRoomTips(db({}, calls), "N", { messages: [{ seq: 1, for_me: true }] }, { room: "r", as_agent: "甲" }), { messages: [{ seq: 1, for_me: true }] });
  assertEquals(calls, []);
});

Deno.test("#1917 說要就放在 tips，內文不動；要缺的字一起給", async () => {
  const calls: Call[] = [];
  const got = await withMailTips(db({ asn_relay_mail_tips: { [ID]: TIP }, asn_relay_tip_texts: [{ v: 2 }] }, calls), "N", { messages: [{ id: ID, body: "早安" }, { id: "x", body: "b" }] }, { tips: "1", tip_texts: "2,x,3,2" });
  assertEquals(got, { messages: [{ id: ID, body: "早安", tips: TIP }, { id: "x", body: "b" }], tip_texts: [{ v: 2 }] });
  assertEquals(calls, [["asn_relay_mail_tips", { p_node: "N", p_ids: [ID] }], ["asn_relay_tip_texts", { p_versions: [2, 3] }]]);
});

Deno.test("#1917 群組只問叫醒自己的那幾則", async () => {
  const calls: Call[] = [];
  const messages = [{ seq: 1, for_me: false }, { seq: 2, for_me: true }];
  const got = await withRoomTips(db({ asn_relay_room_tips: { "1": TIP, "2": TIP } }, calls), "N", { messages, last_seq: 2 }, { tips: "1", room: "r", as_agent: "甲" });
  assertEquals(got, { messages: [{ seq: 1, for_me: false }, { seq: 2, for_me: true, tips: TIP }], last_seq: 2 });
  assertEquals(calls, [["asn_relay_room_tips", { p_node: "N", p_member: "N~甲", p_room: "r", p_seqs: [2] }]]);
});

Deno.test("#1917 提示查不到、出錯、太久：信照給", async () => {
  const body = { messages: [{ id: ID, body: "早安" }] };
  assertEquals(await withMailTips(db({ asn_relay_mail_tips: new Error("down") }), "N", body, { tips: "1" }), body);
  assertEquals(await withMailTips(() => Promise.resolve({ data: null, error: { message: "boom" } }), "N", body, { tips: "1" }), body);
  let release = () => {};
  const slow: RpcFn = () => new Promise((done) => { release = () => done({ data: { [ID]: TIP }, error: null }); });
  assertEquals(await withMailTips(slow, "N", body, { tips: "1" }, 5), body);
  release();
});

Deno.test("#1917 版本清單只收正整數，最多十個", () => {
  assertEquals(tipVersions("1,2,-3,0,4.5,abc,2"), [1, 2]);
  assertEquals(tipVersions(Array.from({ length: 20 }, (_, i) => i + 1).join(",")).length, 10);
  assertEquals(tipVersions(undefined), []);
});

Deno.test("#1917 即時連線送來的那一份也帶提示，不然先到的那份沒有，之後拉到同一封又會被略過", async () => {
  const src = await Deno.readTextFile(new URL("./link_push.ts", import.meta.url));
  assertEquals(/async function mailBody.*?withMailTips\(deps\.room\.rpc, node, \{ messages \}, \{ tips: "1" \}\)/s.test(src), true);
});
