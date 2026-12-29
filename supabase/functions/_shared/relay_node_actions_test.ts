// 節點金鑰的基本動作（寄信、收信匣、名單、邀請、重發），打線上進入點整支（見 relay_entry_testkit.ts）。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";
import { sha256Hex } from "./signal.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
const WHO = { tenant: "ta", node: "ROLE1" };
const UUID = "11111111-1111-4111-8111-111111111111";

function fake(handlers: Record<string, (args: Record<string, unknown>) => Json>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: string[] = [];
  const deps: EntryFake = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      const h = handlers[fn];
      return Promise.resolve(h ? { data: h(args), error: null } : { data: null, error: { message: "no handler" } });
    },
    ring: (t) => { rung.push(t); return Promise.resolve(); },
  };
  // 寄信之後還會有別的呼叫（記活動時間等），要看寄信參數就挑寄信那幾次
  const of = (fn: string) => calls.filter((c) => c.fn === fn);
  return { deps, calls, rung, of };
}

Deno.test("send：寄件節點永遠是金鑰驗出來的節點（body 的 from_node 無效）、成功才敲門鈴、錯誤對應狀態碼", async () => {
  const f = fake({ asn_relay_send: () => ({ id: UUID, bell_topic: "bell-x" }), asn_relay_sent_quota: () => null });
  const r = await relayCall(f.deps, WHO, "send", { to_node: "H", body: "hi", from_node: "evil", from_agent: "角色", reply_to: "nope" });
  assertEquals([r.status, r.body], [200, { id: UUID }]);
  assertEquals(f.of("asn_relay_send")[0].args.p_from_node, "ROLE1");
  assertEquals(f.of("asn_relay_send")[0].args.p_reply_to, null);
  assertEquals(f.rung, ["bell-x"]);
  assertEquals((await relayCall(f.deps, WHO, "send", { to_node: 1, body: "x" })).status, 400);
  const rl = fake({ asn_relay_send: () => ({ error: "rate_limited" }) });
  assertEquals((await relayCall(rl.deps, WHO, "send", { to_node: "H", body: "x" })).status, 429);
  assertEquals(rl.rung, []);
  const un = fake({ asn_relay_send: () => ({ error: "unknown_to_node" }) });
  assertEquals((await relayCall(un.deps, WHO, "send", { to_node: "H", body: "x" })).body, { error: "unknown_to_node" });
});

Deno.test("list 用租戶、whoami 回金鑰的節點；inbox／ack／sent_status 用節點；ids 要是 uuid；金鑰不認得 401", async () => {
  const f = fake({
    asn_relay_list: () => [{ id: "H" }], asn_relay_inbox: () => [], asn_relay_ack: () => 1, asn_relay_sent_status: () => [], asn_relay_key_state: () => "unknown",
  });
  assertEquals((await relayCall(f.deps, WHO, "list")).body, { members: [{ id: "H" }] });
  assertEquals(f.calls[0].args, { p_tenant: "ta" });
  assertEquals((await relayCall(f.deps, WHO, "whoami")).body, { node: "ROLE1", bell_topic: "b", update_channel: "stable", line_invite: false, ask_cards_default: 10, exec_cards_default: 3 });
  const withLatest = fake({ asn_relay_latest_version: () => "0.3.53" });
  assertEquals((await relayCall(withLatest.deps, WHO, "whoami")).body, { node: "ROLE1", bell_topic: "b", latest_version: "0.3.53", update_channel: "stable", line_invite: false, ask_cards_default: 10, exec_cards_default: 3 });
  await relayCall(f.deps, WHO, "inbox");
  assertEquals(f.of("asn_relay_inbox").at(-1)!.args, { p_node: "ROLE1" });
  assertEquals((await relayCall(f.deps, WHO, "ack", { ids: [UUID] })).body, { acked: 1 });
  assertEquals((await relayCall(f.deps, WHO, "ack", { ids: ["x"] })).status, 400);
  assertEquals((await relayCall(f.deps, WHO, "ack", { ids: Array(101).fill(UUID) })).status, 400);
  assertEquals((await relayCall(f.deps, WHO, "sent_status", { ids: Array(51).fill(UUID) })).status, 400);
  assertEquals((await relayCall(f.deps, WHO, "nope")).status, 404);
  assertEquals((await relayCall(f.deps, null, "whoami")).status, 401);
});

Deno.test("invite／reissue：碼只以雜湊進資料庫；forbidden／not_found 對應 403／404", async () => {
  const f = fake({
    asn_relay_invite: () => ({ expires_at: "2030", prefix: "t2-" }), asn_relay_reissue: () => ({ expires_at: "2030" }),
  });
  const inv = await relayCall(f.deps, WHO, "invite", { note: "x" });
  assertEquals(inv.status, 200);
  assertEquals(inv.body.prefix, "t2-");
  assert(/^[A-Za-z0-9_-]{32}$/.test(inv.body.invite));
  assertEquals(f.of("asn_relay_invite")[0].args.p_code_hash, await sha256Hex(inv.body.invite));
  const re = await relayCall(f.deps, WHO, "reissue", { id: "H" });
  assertEquals(f.of("asn_relay_reissue")[0].args.p_code_hash, await sha256Hex(re.body.code));
  assertEquals((await relayCall(f.deps, WHO, "reissue", { id: "bad id!" })).status, 400);
  assertEquals((await relayCall(f.deps, WHO, "update", { id: "H", machine: "書房" })).status, 404, "update 已移除");
  const forbidden = fake({ asn_relay_invite: () => ({ error: "forbidden" }) });
  assertEquals((await relayCall(forbidden.deps, WHO, "invite", {})).status, 403);
  const missing = fake({ asn_relay_reissue: () => ({ error: "not_found" }) });
  assertEquals((await relayCall(missing.deps, WHO, "reissue", { id: "H" })).status, 404);
});

Deno.test("sent_status：有一個編號格式不對就整批 400，不碰資料庫", async () => {
  const f = fake({ asn_relay_sent_status: () => [] });
  const r = await relayCall(f.deps, WHO, "sent_status", { ids: [UUID, "x"] });
  assertEquals([r.status, r.body], [400, { error: "bad_ids" }]);
  assertEquals(f.calls, []);
});

Deno.test("invite：備註超過 200 字只存前 200 字；空字串當沒寫", async () => {
  const f = fake({ asn_relay_invite: () => ({ expires_at: "2030", prefix: "t2-" }) });
  await relayCall(f.deps, WHO, "invite", { note: "甲".repeat(200) + "多的" });
  assertEquals(f.of("asn_relay_invite")[0].args.p_note, "甲".repeat(200));
  await relayCall(f.deps, WHO, "invite", { note: "" });
  assertEquals(f.of("asn_relay_invite")[1].args.p_note, null);
});

Deno.test("回應的內容型別是 UTF-8 的 JSON（成功和錯誤都是）", async () => {
  const f = fake({ asn_relay_list: () => [] });
  const want = "application/json; charset=utf-8";
  assertEquals((await relayCall(f.deps, WHO, "list")).contentType, want);
  assertEquals((await relayCall(f.deps, null, "list")).contentType, want);
});

Deno.test("資料庫錯誤回 500 internal（不外洩細節）", async () => {
  const f = fake({});
  const r = await relayCall(f.deps, WHO, "list");
  assertEquals([r.status, r.body], [500, { error: "internal" }]);
});

Deno.test("send：回應附收件夥伴的額度（#5390）：用完照樣寄出並多一個 recipient_quota，只留四個欄位；查不到或出錯一律當 unknown，信不受影響", async () => {
  const quota = { state: "exhausted", window: "five_hour", resets_at: "2026-12-19T10:30:00Z", read_at: "2026-12-19T08:00:00Z", email: "a@b.c" };
  const f = fake({ asn_relay_send: () => ({ id: UUID, bell_topic: "bell-x" }), asn_relay_sent_quota: () => quota });
  const r = await relayCall(f.deps, WHO, "send", { to_node: "H", body: "hi" });
  assertEquals([r.status, r.body], [200, { id: UUID, recipient_quota: { state: "exhausted", window: "five_hour", resets_at: "2026-12-19T10:30:00Z", read_at: "2026-12-19T08:00:00Z" } }]);
  assertEquals(f.of("asn_relay_sent_quota")[0].args, { p_from_node: "ROLE1", p_msg_id: UUID });
  const broken = fake({ asn_relay_send: () => ({ id: UUID, bell_topic: "bell-x" }) });
  const r2 = await relayCall(broken.deps, WHO, "send", { to_node: "H", body: "hi" });
  assertEquals([r2.status, r2.body], [200, { id: UUID, recipient_quota: { state: "unknown", window: null, resets_at: null, read_at: null } }]);
});

Deno.test("send：expects_reply（寄件人明說要不要等回信）true／false 帶進資料庫函式；沒給或 null 不帶；型別不對 400 且不碰資料庫", async () => {
  const f = fake({ asn_relay_send: () => ({ id: UUID, bell_topic: "bell-x" }), asn_relay_sent_quota: () => null });
  const lastSend = () => f.of("asn_relay_send").at(-1)!.args;
  assertEquals((await relayCall(f.deps, WHO, "send", { to_node: "H", body: "請回我", expects_reply: true })).status, 200);
  assertEquals(lastSend().p_expects_reply, true);
  assertEquals((await relayCall(f.deps, WHO, "send", { to_node: "H", body: "告知", expects_reply: false })).status, 200);
  assertEquals(lastSend().p_expects_reply, false);
  // 沒給／null：不帶 p_expects_reply（所以舊簽章的函式、舊程式照舊能呼叫），信的欄位就是 null
  for (const body of [{ to_node: "H", body: "舊程式" }, { to_node: "H", body: "舊程式", expects_reply: null }]) {
    await relayCall(f.deps, WHO, "send", body);
    assertEquals("p_expects_reply" in lastSend(), false);
  }
  const before = f.calls.length;
  for (const bad of ["yes", "true", 1, 0, {}, []]) {
    const r = await relayCall(f.deps, WHO, "send", { to_node: "H", body: "x", expects_reply: bad });
    assertEquals([r.status, r.body], [400, { error: "bad_expects_reply" }], String(bad));
  }
  assertEquals(f.calls.length, before);
  assertEquals(f.rung.length, 4);   // 型別不對的不會敲門鈴
});

Deno.test("inbox：資料庫回來的信帶 expects_reply（true／false／null）原樣交給呼叫端，不加工", async () => {
  const mails = [{ id: UUID, body: "a", expects_reply: true }, { id: UUID, body: "b", expects_reply: false }, { id: UUID, body: "舊信", expects_reply: null }];
  const f = fake({ asn_relay_inbox: () => mails, asn_relay_attach_for: () => [] });
  assertEquals((await relayCall(f.deps, WHO, "inbox")).body, { messages: mails });
});
